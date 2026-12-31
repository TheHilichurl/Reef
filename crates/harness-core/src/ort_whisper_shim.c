#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <stdio.h>
#include "onnxruntime_c_api.h"

#define REEF_MAX_LAYERS 64
#define REEF_MAX_IO     (4 * REEF_MAX_LAYERS + 8)

typedef const OrtApiBase* (ORT_API_CALL* PfnOrtGetApiBase)(void);
typedef OrtStatus* (ORT_API_CALL* PfnAppendDml)(OrtSessionOptions* options, int device_id);

typedef struct ReefWhisperCtx {
    HMODULE dll;
    const OrtApi* api;
    OrtEnv* env;
    OrtSessionOptions* opts_enc;
    OrtSessionOptions* opts_dec;
    OrtSession* enc_sess;
    OrtSession* dec_sess;       /* prefill or merged decoder */
    OrtSession* dec_past_sess;  /* optional split decoder_with_past_model */
    OrtMemoryInfo* mem_info;
    OrtAllocator* allocator;

    int n_mels;
    int num_layers;
    int num_heads;
    int head_dim;
    int hidden_dim;
    int has_kv_cache;           /* 1 = merged (use_cache_branch), 2 = split (dec_sess + dec_past_sess), 0 = legacy */
    int using_dml;

    /* Persistent KV-cache tensors across autoregressive decode steps for one 30s chunk */
    OrtValue* dec_k[REEF_MAX_LAYERS];
    OrtValue* dec_v[REEF_MAX_LAYERS];
    OrtValue* enc_k[REEF_MAX_LAYERS];
    OrtValue* enc_v[REEF_MAX_LAYERS];

    /* Pre-formatted ONNX tensor names */
    char past_dec_k_names[REEF_MAX_LAYERS][48];
    char past_dec_v_names[REEF_MAX_LAYERS][48];
    char past_enc_k_names[REEF_MAX_LAYERS][48];
    char past_enc_v_names[REEF_MAX_LAYERS][48];
    char pres_dec_k_names[REEF_MAX_LAYERS][48];
    char pres_dec_v_names[REEF_MAX_LAYERS][48];
    char pres_enc_k_names[REEF_MAX_LAYERS][48];
    char pres_enc_v_names[REEF_MAX_LAYERS][48];

    /* Reusable scratch buffers for empty KV / dummy encoder_hidden_states / bool flags */
    float dummy_zero_buf[4096];
    uint8_t bool_false;
    uint8_t bool_true;
} ReefWhisperCtx;

static void set_err(char* buf, int cap, const char* msg) {
    if (!buf || cap <= 0) return;
    if (!msg) msg = "unknown ORT error";
    snprintf(buf, (size_t)cap, "%s", msg);
}

static int check_status(const OrtApi* api, OrtStatus* st, char* err_buf, int err_cap) {
    if (!st) return 0;
    const char* msg = api->GetErrorMessage(st);
    set_err(err_buf, err_cap, msg);
    api->ReleaseStatus(st);
    return -1;
}

void reef_whisper_reset_kv(ReefWhisperCtx* ctx) {
    if (!ctx || !ctx->api) return;
    const OrtApi* api = ctx->api;
    for (int i = 0; i < REEF_MAX_LAYERS; ++i) {
        if (ctx->dec_k[i]) { api->ReleaseValue(ctx->dec_k[i]); ctx->dec_k[i] = NULL; }
        if (ctx->dec_v[i]) { api->ReleaseValue(ctx->dec_v[i]); ctx->dec_v[i] = NULL; }
        if (ctx->enc_k[i]) { api->ReleaseValue(ctx->enc_k[i]); ctx->enc_k[i] = NULL; }
        if (ctx->enc_v[i]) { api->ReleaseValue(ctx->enc_v[i]); ctx->enc_v[i] = NULL; }
    }
}

void reef_whisper_destroy(ReefWhisperCtx* ctx) {
    if (!ctx) return;
    reef_whisper_reset_kv(ctx);
    const OrtApi* api = ctx->api;
    if (api) {
        if (ctx->dec_past_sess) api->ReleaseSession(ctx->dec_past_sess);
        if (ctx->dec_sess) api->ReleaseSession(ctx->dec_sess);
        if (ctx->enc_sess) api->ReleaseSession(ctx->enc_sess);
        if (ctx->opts_enc) api->ReleaseSessionOptions(ctx->opts_enc);
        if (ctx->opts_dec) api->ReleaseSessionOptions(ctx->opts_dec);
        if (ctx->mem_info) api->ReleaseMemoryInfo(ctx->mem_info);
        if (ctx->env) api->ReleaseEnv(ctx->env);
    }
    if (ctx->dll) FreeLibrary(ctx->dll);
    free(ctx);
}

static void introspect_models(ReefWhisperCtx* ctx) {
    const OrtApi* api = ctx->api;
    ctx->n_mels = 80;
    ctx->num_layers = 0;
    ctx->num_heads = 12;
    ctx->head_dim = 64;
    ctx->hidden_dim = 768;
    ctx->has_kv_cache = 0;

    /* 1. Introspect encoder input_features (n_mels) and last_hidden_state (hidden_dim) */
    if (ctx->enc_sess) {
        OrtTypeInfo* ti = NULL;
        if (api->SessionGetInputTypeInfo(ctx->enc_sess, 0, &ti) == NULL && ti) {
            const OrtTensorTypeAndShapeInfo* tsi = NULL;
            if (api->CastTypeInfoToTensorInfo(ti, &tsi) == NULL && tsi) {
                size_t nd = 0;
                if (api->GetDimensionsCount(tsi, &nd) == NULL && nd >= 2 && nd <= 4) {
                    int64_t dims[4] = {0, 0, 0, 0};
                    if (api->GetDimensions(tsi, dims, nd) == NULL && dims[1] > 0) {
                        ctx->n_mels = (int)dims[1];
                    }
                }
            }
            api->ReleaseTypeInfo(ti);
        }
        OrtTypeInfo* oti = NULL;
        if (api->SessionGetOutputTypeInfo(ctx->enc_sess, 0, &oti) == NULL && oti) {
            const OrtTensorTypeAndShapeInfo* tsi = NULL;
            if (api->CastTypeInfoToTensorInfo(oti, &tsi) == NULL && tsi) {
                size_t nd = 0;
                if (api->GetDimensionsCount(tsi, &nd) == NULL && nd >= 3 && nd <= 4) {
                    int64_t dims[4] = {0, 0, 0, 0};
                    if (api->GetDimensions(tsi, dims, nd) == NULL && dims[2] > 0) {
                        ctx->hidden_dim = (int)dims[2];
                    }
                }
            }
            api->ReleaseTypeInfo(oti);
        }
    }

    /* 2. Introspect decoder KV-cache structure from dec_past_sess (if split) or dec_sess (if merged) */
    OrtSession* probe = ctx->dec_past_sess ? ctx->dec_past_sess : ctx->dec_sess;
    if (!probe || !ctx->allocator) return;

    size_t in_count = 0;
    if (api->SessionGetInputCount(probe, &in_count) != NULL) return;

    int has_use_cache_branch = 0;
    int max_layer = -1;
    int first_kv_idx = -1;

    for (size_t i = 0; i < in_count; ++i) {
        char* name = NULL;
        if (api->SessionGetInputName(probe, i, ctx->allocator, &name) != NULL || !name) {
            continue;
        }
        if (strcmp(name, "use_cache_branch") == 0) {
            has_use_cache_branch = 1;
        } else if (strncmp(name, "past_key_values.", 16) == 0) {
            int layer = atoi(name + 16);
            if (layer > max_layer) max_layer = layer;
            if (first_kv_idx < 0 && strstr(name, ".decoder.key") != NULL) {
                first_kv_idx = (int)i;
            }
        }
        (void)api->AllocatorFree(ctx->allocator, name);
    }

    if (max_layer >= 0 && max_layer < REEF_MAX_LAYERS) {
        ctx->num_layers = max_layer + 1;
        if (ctx->dec_past_sess) {
            ctx->has_kv_cache = 2; /* split prefill + past sessions */
        } else if (has_use_cache_branch) {
            ctx->has_kv_cache = 1; /* merged decoder with use_cache_branch */
        }
    }

    if (first_kv_idx >= 0) {
        OrtTypeInfo* kv_ti = NULL;
        if (api->SessionGetInputTypeInfo(probe, (size_t)first_kv_idx, &kv_ti) == NULL && kv_ti) {
            const OrtTensorTypeAndShapeInfo* tsi = NULL;
            if (api->CastTypeInfoToTensorInfo(kv_ti, &tsi) == NULL && tsi) {
                size_t nd = 0;
                if (api->GetDimensionsCount(tsi, &nd) == NULL && nd == 4) {
                    int64_t dims[4] = {0, 0, 0, 0};
                    if (api->GetDimensions(tsi, dims, 4) == NULL) {
                        if (dims[1] > 0) ctx->num_heads = (int)dims[1];
                        if (dims[3] > 0) ctx->head_dim = (int)dims[3];
                    }
                }
            }
            api->ReleaseTypeInfo(kv_ti);
        }
    }

    for (int l = 0; l < ctx->num_layers; ++l) {
        snprintf(ctx->past_dec_k_names[l], sizeof(ctx->past_dec_k_names[l]), "past_key_values.%d.decoder.key", l);
        snprintf(ctx->past_dec_v_names[l], sizeof(ctx->past_dec_v_names[l]), "past_key_values.%d.decoder.value", l);
        snprintf(ctx->past_enc_k_names[l], sizeof(ctx->past_enc_k_names[l]), "past_key_values.%d.encoder.key", l);
        snprintf(ctx->past_enc_v_names[l], sizeof(ctx->past_enc_v_names[l]), "past_key_values.%d.encoder.value", l);
        snprintf(ctx->pres_dec_k_names[l], sizeof(ctx->pres_dec_k_names[l]), "present.%d.decoder.key", l);
        snprintf(ctx->pres_dec_v_names[l], sizeof(ctx->pres_dec_v_names[l]), "present.%d.decoder.value", l);
        snprintf(ctx->pres_enc_k_names[l], sizeof(ctx->pres_enc_k_names[l]), "present.%d.encoder.key", l);
        snprintf(ctx->pres_enc_v_names[l], sizeof(ctx->pres_enc_v_names[l]), "present.%d.encoder.value", l);
    }
}

ReefWhisperCtx* reef_whisper_create_ex(
    const uint16_t* ort_dll_path,
    const uint16_t* enc_path,
    const uint16_t* dec_path,
    const uint16_t* dec_past_path,
    int threads,
    int use_dml,
    int* out_n_mels,
    int* out_num_layers,
    int* out_num_heads,
    int* out_head_dim,
    int* out_has_kv_cache,
    int* out_using_dml,
    char* err_buf,
    int err_cap
) {
    ReefWhisperCtx* ctx = (ReefWhisperCtx*)calloc(1, sizeof(ReefWhisperCtx));
    if (!ctx) {
        set_err(err_buf, err_cap, "out of memory");
        return NULL;
    }
    ctx->bool_false = 0;
    ctx->bool_true = 1;

    ctx->dll = LoadLibraryW((const wchar_t*)ort_dll_path);
    if (!ctx->dll) {
        set_err(err_buf, err_cap, "LoadLibraryW failed for onnxruntime.dll");
        reef_whisper_destroy(ctx);
        return NULL;
    }

    PfnOrtGetApiBase pfn = (PfnOrtGetApiBase)GetProcAddress(ctx->dll, "OrtGetApiBase");
    if (!pfn) {
        set_err(err_buf, err_cap, "OrtGetApiBase not found in onnxruntime.dll");
        reef_whisper_destroy(ctx);
        return NULL;
    }
    const OrtApiBase* base = pfn();
    ctx->api = base ? base->GetApi(ORT_API_VERSION) : NULL;
    if (!ctx->api) {
        set_err(err_buf, err_cap, "ORT GetApi(ORT_API_VERSION) returned NULL");
        reef_whisper_destroy(ctx);
        return NULL;
    }

    const OrtApi* api = ctx->api;
    if (check_status(api, api->CreateEnv(ORT_LOGGING_LEVEL_ERROR, "reef_stt", &ctx->env), err_buf, err_cap) != 0) {
        reef_whisper_destroy(ctx);
        return NULL;
    }
    if (check_status(api, api->GetAllocatorWithDefaultOptions(&ctx->allocator), err_buf, err_cap) != 0) {
        reef_whisper_destroy(ctx);
        return NULL;
    }
    if (check_status(api, api->CreateCpuMemoryInfo(OrtArenaAllocator, OrtMemTypeDefault, &ctx->mem_info), err_buf, err_cap) != 0) {
        reef_whisper_destroy(ctx);
        return NULL;
    }

    int n_threads = threads > 0 ? threads : 6;
    if (check_status(api, api->CreateSessionOptions(&ctx->opts_enc), err_buf, err_cap) != 0) {
        reef_whisper_destroy(ctx);
        return NULL;
    }
    (void)api->SetIntraOpNumThreads(ctx->opts_enc, n_threads);
    (void)api->SetInterOpNumThreads(ctx->opts_enc, 1);
    (void)api->SetSessionGraphOptimizationLevel(ctx->opts_enc, ORT_ENABLE_ALL);
    (void)api->AddSessionConfigEntry(ctx->opts_enc, "session.intra_op.allow_spinning", "1");

    if (check_status(api, api->CreateSessionOptions(&ctx->opts_dec), err_buf, err_cap) != 0) {
        reef_whisper_destroy(ctx);
        return NULL;
    }
    (void)api->SetIntraOpNumThreads(ctx->opts_dec, n_threads);
    (void)api->SetInterOpNumThreads(ctx->opts_dec, 1);
    (void)api->SetSessionGraphOptimizationLevel(ctx->opts_dec, ORT_ENABLE_ALL);
    (void)api->AddSessionConfigEntry(ctx->opts_dec, "session.intra_op.allow_spinning", "1");

    int enc_loaded = 0;
    if (use_dml != 0) {
        PfnAppendDml pfn_dml = (PfnAppendDml)GetProcAddress(ctx->dll, "OrtSessionOptionsAppendExecutionProvider_DML");
        if (pfn_dml) {
            (void)api->DisableMemPattern(ctx->opts_enc);
            (void)api->SetSessionExecutionMode(ctx->opts_enc, ORT_SEQUENTIAL);
            OrtStatus* st_e = pfn_dml(ctx->opts_enc, 0);
            if (!st_e) {
                OrtStatus* st_sess = api->CreateSession(ctx->env, (const wchar_t*)enc_path, ctx->opts_enc, &ctx->enc_sess);
                if (!st_sess && ctx->enc_sess) {
                    ctx->using_dml = 1;
                    enc_loaded = 1;
                } else {
                    if (st_sess) api->ReleaseStatus(st_sess);
                    /* Safe automatic fallback to CPU AVX2 if DirectML driver/device rejects encoder graph */
                    api->ReleaseSessionOptions(ctx->opts_enc);
                    ctx->opts_enc = NULL;
                    if (check_status(api, api->CreateSessionOptions(&ctx->opts_enc), err_buf, err_cap) != 0) {
                        reef_whisper_destroy(ctx);
                        return NULL;
                    }
                    (void)api->SetIntraOpNumThreads(ctx->opts_enc, n_threads);
                    (void)api->SetInterOpNumThreads(ctx->opts_enc, 1);
                    (void)api->SetSessionGraphOptimizationLevel(ctx->opts_enc, ORT_ENABLE_ALL);
                }
            } else {
                api->ReleaseStatus(st_e);
            }
            if (use_dml >= 2) {
                (void)api->DisableMemPattern(ctx->opts_dec);
                (void)api->SetSessionExecutionMode(ctx->opts_dec, ORT_SEQUENTIAL);
                OrtStatus* st_d = pfn_dml(ctx->opts_dec, 0);
                if (st_d) {
                    api->ReleaseStatus(st_d);
                } else if (ctx->using_dml == 1) {
                    ctx->using_dml = 2;
                }
            }
        }
    }

    if (!enc_loaded) {
        if (check_status(api, api->CreateSession(ctx->env, (const wchar_t*)enc_path, ctx->opts_enc, &ctx->enc_sess), err_buf, err_cap) != 0) {
            reef_whisper_destroy(ctx);
            return NULL;
        }
    }
    if (check_status(api, api->CreateSession(ctx->env, (const wchar_t*)dec_path, ctx->opts_dec, &ctx->dec_sess), err_buf, err_cap) != 0) {
        reef_whisper_destroy(ctx);
        return NULL;
    }
    if (dec_past_path && dec_past_path[0] != 0) {
        if (check_status(api, api->CreateSession(ctx->env, (const wchar_t*)dec_past_path, ctx->opts_dec, &ctx->dec_past_sess), err_buf, err_cap) != 0) {
            reef_whisper_destroy(ctx);
            return NULL;
        }
    }

    introspect_models(ctx);

    if (out_n_mels) *out_n_mels = ctx->n_mels;
    if (out_num_layers) *out_num_layers = ctx->num_layers;
    if (out_num_heads) *out_num_heads = ctx->num_heads;
    if (out_head_dim) *out_head_dim = ctx->head_dim;
    if (out_has_kv_cache) *out_has_kv_cache = ctx->has_kv_cache;
    if (out_using_dml) *out_using_dml = ctx->using_dml;
    return ctx;
}

int reef_whisper_encode_ex(
    ReefWhisperCtx* ctx,
    const float* mel_data,
    int n_mels,
    int n_frames,
    float* out_hidden,
    int max_out_elems,
    int* out_frames,
    int* out_dim,
    char* err_buf,
    int err_cap
) {
    if (!ctx || !ctx->enc_sess || !mel_data || !out_hidden || n_mels <= 0 || n_frames <= 0) {
        set_err(err_buf, err_cap, "invalid arguments to reef_whisper_encode_ex");
        return -1;
    }
    const OrtApi* api = ctx->api;
    int64_t in_shape[3] = {1, (int64_t)n_mels, (int64_t)n_frames};
    OrtValue* in_tensor = NULL;
    if (check_status(api, api->CreateTensorWithDataAsOrtValue(
            ctx->mem_info, (void*)mel_data, (size_t)n_mels * (size_t)n_frames * sizeof(float),
            in_shape, 3, ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, &in_tensor), err_buf, err_cap) != 0) {
        return -1;
    }

    const char* in_names[1] = {"input_features"};
    const char* out_names[1] = {"last_hidden_state"};
    OrtValue* out_tensor = NULL;
    int rc = check_status(api, api->Run(
        ctx->enc_sess, NULL, in_names, (const OrtValue* const*)&in_tensor, 1,
        out_names, 1, &out_tensor), err_buf, err_cap);
    api->ReleaseValue(in_tensor);
    if (rc != 0 || !out_tensor) return -1;

    OrtTensorTypeAndShapeInfo* info = NULL;
    if (check_status(api, api->GetTensorTypeAndShape(out_tensor, &info), err_buf, err_cap) != 0) {
        api->ReleaseValue(out_tensor);
        return -1;
    }
    size_t ndim = 0;
    (void)api->GetDimensionsCount(info, &ndim);
    int64_t dims[4] = {1, 1500, ctx->hidden_dim, 1};
    if (ndim <= 4) (void)api->GetDimensions(info, dims, ndim);
    api->ReleaseTensorTypeAndShapeInfo(info);

    int frames = (ndim >= 2) ? (int)dims[1] : 1500;
    int dim = (ndim >= 3) ? (int)dims[2] : ctx->hidden_dim;
    ctx->hidden_dim = dim;
    int total = frames * dim;
    if (total > max_out_elems) {
        api->ReleaseValue(out_tensor);
        set_err(err_buf, err_cap, "encoder output exceeds buffer capacity");
        return -1;
    }

    float* data = NULL;
    if (check_status(api, api->GetTensorMutableData(out_tensor, (void**)&data), err_buf, err_cap) != 0) {
        api->ReleaseValue(out_tensor);
        return -1;
    }
    memcpy(out_hidden, data, (size_t)total * sizeof(float));
    api->ReleaseValue(out_tensor);
    if (out_frames) *out_frames = frames;
    if (out_dim) *out_dim = dim;
    return 0;
}

static int extract_last_logits(
    const OrtApi* api,
    OrtValue* logits_tensor,
    int seq_len,
    float* out_last_logits,
    int max_vocab,
    int* out_vocab_size,
    char* err_buf,
    int err_cap
) {
    OrtTensorTypeAndShapeInfo* info = NULL;
    if (check_status(api, api->GetTensorTypeAndShape(logits_tensor, &info), err_buf, err_cap) != 0) {
        return -1;
    }
    size_t ndim = 0;
    (void)api->GetDimensionsCount(info, &ndim);
    int64_t dims[4] = {1, (int64_t)seq_len, 51865, 1};
    if (ndim <= 4) (void)api->GetDimensions(info, dims, ndim);
    api->ReleaseTensorTypeAndShapeInfo(info);

    int out_seq = (ndim >= 2) ? (int)dims[1] : seq_len;
    int vocab = (ndim >= 3) ? (int)dims[2] : 51865;
    if (vocab > max_vocab) {
        set_err(err_buf, err_cap, "decoder vocab exceeds buffer capacity");
        return -1;
    }

    float* data = NULL;
    if (check_status(api, api->GetTensorMutableData(logits_tensor, (void**)&data), err_buf, err_cap) != 0) {
        return -1;
    }
    size_t last_offset = (size_t)(out_seq > 0 ? out_seq - 1 : 0) * (size_t)vocab;
    memcpy(out_last_logits, data + last_offset, (size_t)vocab * sizeof(float));
    if (out_vocab_size) *out_vocab_size = vocab;
    return 0;
}

/**
 * Phase 1 (Step 0): Runs decoder prefill on `input_ids[1, seq_len]` + `encoder_hidden_states`,
 * captures all `2 * num_layers` encoder cross-attention KV tensors (reused O(1) across the whole
 * chunk) and `2 * num_layers` decoder self-attention KV tensors, and copies final-position logits.
 */
int reef_whisper_prefill(
    ReefWhisperCtx* ctx,
    const int64_t* input_ids,
    int seq_len,
    const float* hidden,
    int hidden_frames,
    int hidden_dim,
    float* out_last_logits,
    int max_vocab,
    int* out_vocab_size,
    char* err_buf,
    int err_cap
) {
    if (!ctx || !ctx->dec_sess || !input_ids || seq_len <= 0 || !hidden || !out_last_logits) {
        set_err(err_buf, err_cap, "invalid arguments to reef_whisper_prefill");
        return -1;
    }
    reef_whisper_reset_kv(ctx);
    const OrtApi* api = ctx->api;

    int64_t id_shape[2] = {1, (int64_t)seq_len};
    int64_t hid_shape[3] = {1, (int64_t)hidden_frames, (int64_t)hidden_dim};
    OrtValue* id_tensor = NULL;
    OrtValue* hid_tensor = NULL;
    OrtValue* empty_kv = NULL;
    OrtValue* flag_tensor = NULL;

    if (check_status(api, api->CreateTensorWithDataAsOrtValue(
            ctx->mem_info, (void*)input_ids, (size_t)seq_len * sizeof(int64_t),
            id_shape, 2, ONNX_TENSOR_ELEMENT_DATA_TYPE_INT64, &id_tensor), err_buf, err_cap) != 0) {
        return -1;
    }
    if (check_status(api, api->CreateTensorWithDataAsOrtValue(
            ctx->mem_info, (void*)hidden, (size_t)hidden_frames * (size_t)hidden_dim * sizeof(float),
            hid_shape, 3, ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, &hid_tensor), err_buf, err_cap) != 0) {
        api->ReleaseValue(id_tensor);
        return -1;
    }

    const char* in_names[REEF_MAX_IO];
    const OrtValue* inputs[REEF_MAX_IO];
    const char* out_names[REEF_MAX_IO];
    OrtValue* outputs[REEF_MAX_IO];
    memset(outputs, 0, sizeof(outputs));

    size_t n_in = 0;
    size_t n_out = 0;
    in_names[n_in] = "input_ids"; inputs[n_in++] = id_tensor;
    in_names[n_in] = "encoder_hidden_states"; inputs[n_in++] = hid_tensor;

    out_names[n_out++] = "logits";

    if (ctx->has_kv_cache == 1) {
        /* Merged decoder: supply empty [1, num_heads, 0, head_dim] past tensors + use_cache_branch=false */
        int64_t empty_shape[4] = {1, (int64_t)ctx->num_heads, 0, (int64_t)ctx->head_dim};
        if (check_status(api, api->CreateTensorWithDataAsOrtValue(
                ctx->mem_info, ctx->dummy_zero_buf, 0,
                empty_shape, 4, ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, &empty_kv), err_buf, err_cap) != 0) {
            api->ReleaseValue(id_tensor);
            api->ReleaseValue(hid_tensor);
            return -1;
        }
        int64_t flag_shape[1] = {1};
        if (check_status(api, api->CreateTensorWithDataAsOrtValue(
                ctx->mem_info, &ctx->bool_false, sizeof(uint8_t),
                flag_shape, 1, ONNX_TENSOR_ELEMENT_DATA_TYPE_BOOL, &flag_tensor), err_buf, err_cap) != 0) {
            api->ReleaseValue(empty_kv);
            api->ReleaseValue(id_tensor);
            api->ReleaseValue(hid_tensor);
            return -1;
        }
        for (int l = 0; l < ctx->num_layers; ++l) {
            in_names[n_in] = ctx->past_dec_k_names[l]; inputs[n_in++] = empty_kv;
            in_names[n_in] = ctx->past_dec_v_names[l]; inputs[n_in++] = empty_kv;
            in_names[n_in] = ctx->past_enc_k_names[l]; inputs[n_in++] = empty_kv;
            in_names[n_in] = ctx->past_enc_v_names[l]; inputs[n_in++] = empty_kv;
        }
        in_names[n_in] = "use_cache_branch"; inputs[n_in++] = flag_tensor;
    }

    if (ctx->has_kv_cache >= 1) {
        for (int l = 0; l < ctx->num_layers; ++l) {
            out_names[n_out++] = ctx->pres_dec_k_names[l];
            out_names[n_out++] = ctx->pres_dec_v_names[l];
            out_names[n_out++] = ctx->pres_enc_k_names[l];
            out_names[n_out++] = ctx->pres_enc_v_names[l];
        }
    }

    int rc = check_status(api, api->Run(
        ctx->dec_sess, NULL, in_names, inputs, n_in,
        out_names, n_out, outputs), err_buf, err_cap);

    if (flag_tensor) api->ReleaseValue(flag_tensor);
    if (empty_kv) api->ReleaseValue(empty_kv);
    api->ReleaseValue(id_tensor);
    api->ReleaseValue(hid_tensor);

    if (rc != 0 || !outputs[0]) {
        for (size_t i = 0; i < n_out; ++i) {
            if (outputs[i]) api->ReleaseValue(outputs[i]);
        }
        return -1;
    }

    int ext_rc = extract_last_logits(api, outputs[0], seq_len, out_last_logits, max_vocab, out_vocab_size, err_buf, err_cap);
    api->ReleaseValue(outputs[0]);

    if (ext_rc != 0) {
        for (size_t i = 1; i < n_out; ++i) {
            if (outputs[i]) api->ReleaseValue(outputs[i]);
        }
        return -1;
    }

    if (ctx->has_kv_cache >= 1) {
        for (int l = 0; l < ctx->num_layers; ++l) {
            size_t base_idx = 1 + (size_t)(l * 4);
            ctx->dec_k[l] = outputs[base_idx + 0];
            ctx->dec_v[l] = outputs[base_idx + 1];
            ctx->enc_k[l] = outputs[base_idx + 2];
            ctx->enc_v[l] = outputs[base_idx + 3];
        }
    }
    return 0;
}

/**
 * Phase 2 (Steps 1..T): Runs O(1) incremental KV-cached decoding for a single `next_token_id`
 * reusing saved `enc_k/enc_v` without recomputing 1500-frame cross-attention.
 */
int reef_whisper_decode_next(
    ReefWhisperCtx* ctx,
    int64_t next_token_id,
    float* out_logits,
    int max_vocab,
    int* out_vocab_size,
    char* err_buf,
    int err_cap
) {
    if (!ctx || ctx->has_kv_cache == 0 || !ctx->dec_k[0] || !ctx->enc_k[0] || !out_logits) {
        set_err(err_buf, err_cap, "reef_whisper_decode_next called without active KV-cache");
        return -1;
    }
    const OrtApi* api = ctx->api;
    int64_t id_shape[2] = {1, 1};
    OrtValue* id_tensor = NULL;
    OrtValue* dummy_hid = NULL;
    OrtValue* flag_tensor = NULL;

    if (check_status(api, api->CreateTensorWithDataAsOrtValue(
            ctx->mem_info, (void*)&next_token_id, sizeof(int64_t),
            id_shape, 2, ONNX_TENSOR_ELEMENT_DATA_TYPE_INT64, &id_tensor), err_buf, err_cap) != 0) {
        return -1;
    }

    const char* in_names[REEF_MAX_IO];
    const OrtValue* inputs[REEF_MAX_IO];
    const char* out_names[REEF_MAX_IO];
    OrtValue* outputs[REEF_MAX_IO];
    memset(outputs, 0, sizeof(outputs));

    size_t n_in = 0;
    size_t n_out = 0;
    OrtSession* sess = (ctx->has_kv_cache == 2 && ctx->dec_past_sess) ? ctx->dec_past_sess : ctx->dec_sess;

    in_names[n_in] = "input_ids"; inputs[n_in++] = id_tensor;

    if (ctx->has_kv_cache == 1) {
        /* Merged decoder requires a tiny [1, 1, hidden_dim] placeholder for encoder_hidden_states (unused on true branch) */
        int hdim = ctx->hidden_dim > 0 && ctx->hidden_dim <= 4096 ? ctx->hidden_dim : 768;
        int64_t dh_shape[3] = {1, 1, (int64_t)hdim};
        if (check_status(api, api->CreateTensorWithDataAsOrtValue(
                ctx->mem_info, ctx->dummy_zero_buf, (size_t)hdim * sizeof(float),
                dh_shape, 3, ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, &dummy_hid), err_buf, err_cap) != 0) {
            api->ReleaseValue(id_tensor);
            return -1;
        }
        in_names[n_in] = "encoder_hidden_states"; inputs[n_in++] = dummy_hid;
    }

    for (int l = 0; l < ctx->num_layers; ++l) {
        in_names[n_in] = ctx->past_dec_k_names[l]; inputs[n_in++] = ctx->dec_k[l];
        in_names[n_in] = ctx->past_dec_v_names[l]; inputs[n_in++] = ctx->dec_v[l];
        in_names[n_in] = ctx->past_enc_k_names[l]; inputs[n_in++] = ctx->enc_k[l];
        in_names[n_in] = ctx->past_enc_v_names[l]; inputs[n_in++] = ctx->enc_v[l];
    }

    out_names[n_out++] = "logits";
    if (ctx->has_kv_cache == 1) {
        int64_t flag_shape[1] = {1};
        if (check_status(api, api->CreateTensorWithDataAsOrtValue(
                ctx->mem_info, &ctx->bool_true, sizeof(uint8_t),
                flag_shape, 1, ONNX_TENSOR_ELEMENT_DATA_TYPE_BOOL, &flag_tensor), err_buf, err_cap) != 0) {
            if (dummy_hid) api->ReleaseValue(dummy_hid);
            api->ReleaseValue(id_tensor);
            return -1;
        }
        in_names[n_in] = "use_cache_branch"; inputs[n_in++] = flag_tensor;

        for (int l = 0; l < ctx->num_layers; ++l) {
            out_names[n_out++] = ctx->pres_dec_k_names[l];
            out_names[n_out++] = ctx->pres_dec_v_names[l];
            out_names[n_out++] = ctx->pres_enc_k_names[l];
            out_names[n_out++] = ctx->pres_enc_v_names[l];
        }
    } else {
        /* Split decoder_with_past_model only outputs present.L.decoder.{key,value} */
        for (int l = 0; l < ctx->num_layers; ++l) {
            out_names[n_out++] = ctx->pres_dec_k_names[l];
            out_names[n_out++] = ctx->pres_dec_v_names[l];
        }
    }

    int rc = check_status(api, api->Run(
        sess, NULL, in_names, inputs, n_in,
        out_names, n_out, outputs), err_buf, err_cap);

    if (flag_tensor) api->ReleaseValue(flag_tensor);
    if (dummy_hid) api->ReleaseValue(dummy_hid);
    api->ReleaseValue(id_tensor);

    if (rc != 0 || !outputs[0]) {
        for (size_t i = 0; i < n_out; ++i) {
            if (outputs[i]) api->ReleaseValue(outputs[i]);
        }
        return -1;
    }

    int ext_rc = extract_last_logits(api, outputs[0], 1, out_logits, max_vocab, out_vocab_size, err_buf, err_cap);
    api->ReleaseValue(outputs[0]);

    if (ext_rc != 0) {
        for (size_t i = 1; i < n_out; ++i) {
            if (outputs[i]) api->ReleaseValue(outputs[i]);
        }
        return -1;
    }

    /* Swap ONLY decoder self-attention KV tensors; keep prefill enc_k/enc_v intact! */
    if (ctx->has_kv_cache == 1) {
        for (int l = 0; l < ctx->num_layers; ++l) {
            size_t base_idx = 1 + (size_t)(l * 4);
            if (ctx->dec_k[l]) api->ReleaseValue(ctx->dec_k[l]);
            if (ctx->dec_v[l]) api->ReleaseValue(ctx->dec_v[l]);
            ctx->dec_k[l] = outputs[base_idx + 0];
            ctx->dec_v[l] = outputs[base_idx + 1];
            /* Release empty dummy encoder KV outputs returned on use_cache_branch=true */
            if (outputs[base_idx + 2]) api->ReleaseValue(outputs[base_idx + 2]);
            if (outputs[base_idx + 3]) api->ReleaseValue(outputs[base_idx + 3]);
        }
    } else {
        for (int l = 0; l < ctx->num_layers; ++l) {
            size_t base_idx = 1 + (size_t)(l * 2);
            if (ctx->dec_k[l]) api->ReleaseValue(ctx->dec_k[l]);
            if (ctx->dec_v[l]) api->ReleaseValue(ctx->dec_v[l]);
            ctx->dec_k[l] = outputs[base_idx + 0];
            ctx->dec_v[l] = outputs[base_idx + 1];
        }
    }
    return 0;
}
#endif
