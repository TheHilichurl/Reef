use harness_core::config::ApiProviderEndpoint;
use harness_core::crud::register_runtime_secret;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fmt;
use std::path::{Path, PathBuf};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum VaultError {
    #[error("vault I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("vault serialization error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("Windows DPAPI protection failed (code {0})")]
    Dpapi(u32),
    #[error("invalid key id: {0}")]
    InvalidKeyId(String),
}

/// Wrapper around an API secret that never prints plaintext in Debug or Display output.
#[derive(Clone, PartialEq, Eq)]
pub struct SecretString(String);

impl SecretString {
    pub fn new(raw: impl Into<String>) -> Self {
        let s = raw.into().trim().to_string();
        register_runtime_secret(&s);
        Self(s)
    }

    pub fn expose(&self) -> &str {
        &self.0
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub fn masked(&self) -> String {
        mask_secret(&self.0)
    }
}

impl fmt::Debug for SecretString {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "SecretString({})", self.masked())
    }
}

impl fmt::Display for SecretString {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.masked())
    }
}

pub fn mask_secret(raw: &str) -> String {
    let trimmed = raw.trim();
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 8 {
        return "********".to_string();
    }
    let head_len = if trimmed.starts_with("meo_live_") || trimmed.starts_with("sk-proj-") {
        12.min(chars.len() - 4)
    } else {
        6.min(chars.len() - 4)
    };
    let head: String = chars[..head_len].iter().collect();
    let tail: String = chars[chars.len() - 4..].iter().collect();
    format!("{head}....{tail}")
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct VaultPayload {
    entries: BTreeMap<String, String>,
}

/// Local encrypted credential store backed by Windows DPAPI (`CryptProtectData`).
/// Keeps plaintext API keys completely out of workspace `config/*.toml` and git repositories.
#[derive(Debug, Clone)]
pub struct CredentialVault {
    path: PathBuf,
}

impl CredentialVault {
    pub fn default_location() -> Self {
        let base = std::env::var_os("APPDATA")
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("USERPROFILE").map(|p| PathBuf::from(p).join(".reef")))
            .unwrap_or_else(|| PathBuf::from("."));
        Self {
            path: base.join("Reef").join("vault.dpapi"),
        }
    }

    pub fn at_path(path: impl AsRef<Path>) -> Self {
        Self {
            path: path.as_ref().to_path_buf(),
        }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn set(&self, key_id: &str, secret: &str) -> Result<String, VaultError> {
        let id = sanitize_key_id(key_id)?;
        let clean_secret = secret.trim();
        if clean_secret.is_empty() {
            return Err(VaultError::InvalidKeyId("secret must not be empty".into()));
        }
        register_runtime_secret(clean_secret);
        let mut payload = self.load_payload().unwrap_or_default();
        payload.entries.insert(id, clean_secret.to_string());
        self.save_payload(&payload)?;
        Ok(mask_secret(clean_secret))
    }

    pub fn get(&self, key_id: &str) -> Result<Option<SecretString>, VaultError> {
        let id = sanitize_key_id(key_id)?;
        let payload = self.load_payload()?;
        Ok(payload.entries.get(&id).map(|s| SecretString::new(s.clone())))
    }

    pub fn delete(&self, key_id: &str) -> Result<bool, VaultError> {
        let id = sanitize_key_id(key_id)?;
        let mut payload = self.load_payload().unwrap_or_default();
        let removed = payload.entries.remove(&id).is_some();
        if removed {
            self.save_payload(&payload)?;
        }
        Ok(removed)
    }

    pub fn list_masked(&self) -> Result<Vec<(String, String)>, VaultError> {
        let payload = self.load_payload()?;
        Ok(payload
            .entries
            .into_iter()
            .map(|(k, v)| {
                register_runtime_secret(&v);
                (k, mask_secret(&v))
            })
            .collect())
    }

    /// Resolves an endpoint's API key in priority order:
    /// 1. Environment variable (`endpoint.api_key_env`)
    /// 2. Windows DPAPI Vault (`endpoint.vault_key_id` or `endpoint.id`)
    /// 3. Inline fallback (`endpoint.api_key`, intended only for local gateways like Ollama)
    pub fn resolve_endpoint_key(&self, endpoint: &ApiProviderEndpoint) -> Option<SecretString> {
        let env_name = endpoint.api_key_env.trim();
        if !env_name.is_empty() {
            if let Ok(val) = std::env::var(env_name) {
                let trimmed = val.trim();
                if !trimmed.is_empty() {
                    return Some(SecretString::new(trimmed));
                }
            }
        }
        let vault_id = endpoint
            .vault_key_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(endpoint.id.as_str());
        if let Ok(Some(sec)) = self.get(vault_id) {
            return Some(sec);
        }
        if let Some(inline) = endpoint
            .api_key
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Some(SecretString::new(inline));
        }
        None
    }

    fn load_payload(&self) -> Result<VaultPayload, VaultError> {
        if !self.path.is_file() {
            return Ok(VaultPayload::default());
        }
        let raw = std::fs::read(&self.path)?;
        if raw.is_empty() {
            return Ok(VaultPayload::default());
        }
        let plain = unprotect_bytes(&raw)?;
        let payload: VaultPayload = serde_json::from_slice(&plain)?;
        for v in payload.entries.values() {
            register_runtime_secret(v);
        }
        Ok(payload)
    }

    fn save_payload(&self, payload: &VaultPayload) -> Result<(), VaultError> {
        if let Some(parent) = self.path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let plain = serde_json::to_vec(payload)?;
        let protected = protect_bytes(&plain)?;
        let tmp = self.path.with_extension("dpapi.tmp");
        std::fs::write(&tmp, protected)?;
        std::fs::rename(&tmp, &self.path)?;
        Ok(())
    }
}

fn sanitize_key_id(raw: &str) -> Result<String, VaultError> {
    let id = raw.trim().to_ascii_lowercase();
    if id.is_empty()
        || !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
    {
        return Err(VaultError::InvalidKeyId(raw.to_string()));
    }
    Ok(id)
}

#[cfg(windows)]
fn protect_bytes(plain: &[u8]) -> Result<Vec<u8>, VaultError> {
    use windows_sys::Win32::Foundation::{GetLastError, LocalFree};
    use windows_sys::Win32::Security::Cryptography::{
        CryptProtectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    let in_blob = CRYPT_INTEGER_BLOB {
        cbData: plain.len() as u32,
        pbData: plain.as_ptr() as *mut u8,
    };
    let mut out_blob = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: std::ptr::null_mut(),
    };
    let ok = unsafe {
        CryptProtectData(
            &in_blob,
            std::ptr::null(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut out_blob,
        )
    };
    if ok == 0 {
        return Err(VaultError::Dpapi(unsafe { GetLastError() }));
    }
    let slice = unsafe { std::slice::from_raw_parts(out_blob.pbData, out_blob.cbData as usize) };
    let res = slice.to_vec();
    unsafe {
        LocalFree(out_blob.pbData as _);
    }
    Ok(res)
}

#[cfg(windows)]
fn unprotect_bytes(protected: &[u8]) -> Result<Vec<u8>, VaultError> {
    use windows_sys::Win32::Foundation::{GetLastError, LocalFree};
    use windows_sys::Win32::Security::Cryptography::{
        CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    let in_blob = CRYPT_INTEGER_BLOB {
        cbData: protected.len() as u32,
        pbData: protected.as_ptr() as *mut u8,
    };
    let mut out_blob = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: std::ptr::null_mut(),
    };
    let ok = unsafe {
        CryptUnprotectData(
            &in_blob,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut out_blob,
        )
    };
    if ok == 0 {
        return Err(VaultError::Dpapi(unsafe { GetLastError() }));
    }
    let slice = unsafe { std::slice::from_raw_parts(out_blob.pbData, out_blob.cbData as usize) };
    let res = slice.to_vec();
    unsafe {
        LocalFree(out_blob.pbData as _);
    }
    Ok(res)
}

#[cfg(not(windows))]
fn protect_bytes(plain: &[u8]) -> Result<Vec<u8>, VaultError> {
    Ok(plain.to_vec())
}

#[cfg(not(windows))]
fn unprotect_bytes(protected: &[u8]) -> Result<Vec<u8>, VaultError> {
    Ok(protected.to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;
    use harness_core::crud::redact_secrets;

    #[test]
    fn dpapi_vault_encrypts_on_disk_and_masks_secret() {
        let tmp = tempfile::tempdir().unwrap();
        let vault_path = tmp.path().join("test.dpapi");
        let vault = CredentialVault::at_path(&vault_path);
        let dummy = "meo_live_1234567890abcdef9999";

        let masked = vault.set("meoai", dummy).unwrap();
        assert!(!masked.contains("abcdef"));
        assert!(masked.ends_with("9999"));

        // Verify raw file on Windows DPAPI does NOT contain plaintext secret
        let raw_bytes = std::fs::read(&vault_path).unwrap();
        let raw_text = String::from_utf8_lossy(&raw_bytes);
        #[cfg(windows)]
        assert!(!raw_text.contains(dummy));

        let loaded = vault.get("meoai").unwrap().unwrap();
        assert_eq!(loaded.expose(), dummy);
        assert!(!format!("{loaded:?}").contains("abcdef"));
        assert!(!redact_secrets(&format!("key={dummy}")).contains(dummy));

        assert!(vault.delete("meoai").unwrap());
        assert!(vault.get("meoai").unwrap().is_none());
    }
}
