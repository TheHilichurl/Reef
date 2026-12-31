/**
 * Reef — Zero-Dependency Offline Rich Formatter (XSS-Hardened)
 * Renders GitHub-Flavored Markdown (Tables, Nested Lists, Task Checkboxes, Blockquotes, Alerts),
 * Syntax-Highlighted Code Blocks (JSON auto-pretty, Rust, JS/TS, Python, PowerShell, Bash, TOML,
 * YAML, SQL, HTML, CSS, Diff +/-), Inline SVG Mermaid Diagrams, Inline/Display LaTeX Math,
 * and Clickable File Chips (#L10-L20).
 *
 * Placeholders use Private-Use-Area codepoints (\uE000..\uE003) with zero Markdown characters
 * so bold/italic/code/syntax regexes can NEVER corrupt inline tokens.
 */
(function (root) {
  function escHtml(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function isSafeHttpUrl(url) {
    const u = String(url || "").trim();
    return /^https?:\/\/[^\s"'<>]+$/i.test(u);
  }

  function isSafeFileHref(href) {
    const h = String(href || "").trim();
    return /^file:\/\/[^\s"'<>]+$/i.test(h);
  }

  function highlightJson(raw) {
    let pretty = raw;
    try {
      pretty = JSON.stringify(JSON.parse(raw.trim()), null, 2);
    } catch {}
    const escaped = escHtml(pretty);
    return escaped.replace(
      /(&quot;(?:\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\&]|&(?!quot;))*&quot;(\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+\-]?\d+)?)/g,
      (m) => {
        if (m.startsWith("&quot;")) {
          if (m.endsWith(":")) {
            return `<span class="tok-key">${m.slice(0, -1)}</span>:`;
          }
          return `<span class="tok-str">${m}</span>`;
        }
        if (/^(true|false|null)$/.test(m)) return `<span class="tok-bool">${m}</span>`;
        return `<span class="tok-num">${m}</span>`;
      }
    );
  }

  function highlightDiff(raw) {
    return String(raw || "")
      .split(/\r?\n/)
      .map((line) => {
        const e = escHtml(line);
        if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("***")) {
          return `<span class="tok-diff-hdr">${e}</span>`;
        }
        if (line.startsWith("@@")) return `<span class="tok-diff-hunk">${e}</span>`;
        if (line.startsWith("+")) return `<span class="tok-diff-add">${e}</span>`;
        if (line.startsWith("-")) return `<span class="tok-diff-del">${e}</span>`;
        return e;
      })
      .join("\n");
  }

  function highlightCode(raw, lang) {
    const l = String(lang || "").trim().toLowerCase();
    if (l === "json" || l === "jsonc") return highlightJson(raw);
    if (l === "diff" || l === "patch") return highlightDiff(raw);

    // PUA placeholders (\uE002t0\uE003) cannot collide with ANY keyword, number, or type regex!
    const tokens = [];
    const pushTok = (cls, txt) => {
      const idx = tokens.length;
      tokens.push(`<span class="${cls}">${escHtml(txt)}</span>`);
      return `\uE002t${idx}\uE003`;
    };

    let s = String(raw || "");

    const hashComment = ["py", "python", "sh", "bash", "zsh", "ps1", "powershell", "yaml", "yml", "toml"].includes(l);
    const slashComment = !hashComment;

    if (slashComment) {
      s = s.replace(/\/\*[\s\S]*?\*\//g, (m) => pushTok("tok-cmt", m));
      s = s.replace(/(^|[^:\\])(\/\/[^\r\n]*)/g, (_, pre, c) => pre + pushTok("tok-cmt", c));
    }
    if (hashComment) {
      s = s.replace(/(^|[\s;])(#[^\r\n]*)/g, (_, pre, c) => pre + pushTok("tok-cmt", c));
    }

    s = s.replace(/"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|`(?:\\.|[^`\\])*`/g, (m) =>
      pushTok("tok-str", m)
    );

    s = escHtml(s);

    if (l === "toml" || l === "yaml" || l === "yml") {
      s = s.replace(/^(\s*\[[^\]]+\])/gm, '<span class="tok-type">$1</span>');
      s = s.replace(/^(\s*[A-Za-z0-9_.-]+)(\s*[:=])/gm, '<span class="tok-key">$1</span>$2');
      s = s.replace(/\b(true|false|null|yes|no)\b/gi, '<span class="tok-bool">$1</span>');
      s = s.replace(/\b(\d+(?:\.\d+)?)\b/g, '<span class="tok-num">$1</span>');
    } else if (l === "html" || l === "xml" || l === "svg") {
      s = s.replace(/(&lt;\/?[A-Za-z0-9_-]+)/g, '<span class="tok-kw">$1</span>');
      s = s.replace(/\b([a-zA-Z0-9_-]+)=/g, '<span class="tok-attr">$1</span>=');
    } else if (l === "css") {
      s = s.replace(/([a-zA-Z-]+)(\s*:)/g, '<span class="tok-key">$1</span>$2');
      s = s.replace(/(#[0-9a-fA-F]{3,8})\b/g, '<span class="tok-num">$1</span>');
    } else {
      const kwSet =
        l === "powershell" || l === "ps1"
          ? /\b(function|param|if|else|elseif|foreach|for|while|switch|try|catch|finally|return|throw|exit|Set-Location|Get-Content|Get-ChildItem|Write-Host|Write-Output|Start-Process|Stop-Process|Invoke-RestMethod)\b/g
          : l === "sql"
          ? /\b(SELECT|FROM|WHERE|JOIN|LEFT|RIGHT|INNER|ON|GROUP|BY|ORDER|LIMIT|INSERT|INTO|VALUES|UPDATE|SET|DELETE|CREATE|TABLE|ALTER|DROP|AS|AND|OR|NOT|NULL|IN|EXISTS)\b/gi
          : /\b(fn|pub|let|mut|const|static|struct|enum|impl|trait|use|mod|match|if|else|for|while|loop|return|async|await|move|where|type|crate|self|Self|super|unsafe|extern|def|class|import|from|try|except|finally|with|as|pass|yield|lambda|raise|function|var|export|default|new|this|switch|case|break|continue|typeof|instanceof|interface|extends|implements|true|false|null|None|True|False|Some|Ok|Err|Result|Option)\b/g;

      s = s.replace(kwSet, '<span class="tok-kw">$1</span>');
      if (l === "powershell" || l === "ps1" || l === "bash" || l === "sh") {
        s = s.replace(/(\$[A-Za-z0-9_:]+)/g, '<span class="tok-attr">$1</span>');
      }
      s = s.replace(/\b([A-Z][A-Za-z0-9_]{2,})\b/g, '<span class="tok-type">$1</span>');
      s = s.replace(/\b(0x[0-9a-fA-F_]+|\d+(?:\.\d+)?)\b/g, '<span class="tok-num">$1</span>');
    }

    s = s.replace(/\uE002t(\d+)\uE003/g, (_, i) => tokens[Number(i)] || "");
    return s;
  }

  function renderLatexInline(expr) {
    let s = escHtml(String(expr || "").trim());
    const map = {
      "\\alpha": "&alpha;", "\\beta": "&beta;", "\\gamma": "&gamma;", "\\delta": "&delta;",
      "\\theta": "&theta;", "\\lambda": "&lambda;", "\\mu": "&mu;", "\\pi": "&pi;",
      "\\sigma": "&sigma;", "\\omega": "&omega;", "\\Delta": "&Delta;", "\\Sigma": "&Sigma;",
      "\\sum": "&sum;", "\\prod": "&prod;", "\\int": "&int;", "\\infty": "&infin;",
      "\\le": "&le;", "\\leq": "&le;", "\\ge": "&ge;", "\\geq": "&ge;", "\\neq": "&ne;",
      "\\approx": "&asymp;", "\\times": "&times;", "\\cdot": "&middot;", "\\pm": "&plusmn;",
      "\\to": "&rarr;", "\\rightarrow": "&rarr;", "\\leftarrow": "&larr;", "\\Rightarrow": "&rArr;",
    };
    for (const [k, v] of Object.entries(map)) s = s.split(k).join(v);
    s = s.replace(/\\frac\{([^}]+)\}\{([^}]+)\}/g, '<span class="frac"><span>$1</span>/<span>$2</span></span>');
    s = s.replace(/\\sqrt\{([^}]+)\}/g, "&radic;($1)");
    s = s.replace(/\^\{([^}]+)\}/g, "<sup>$1</sup>").replace(/\^([a-zA-Z0-9])/g, "<sup>$1</sup>");
    s = s.replace(/_\{([^}]+)\}/g, "<sub>$1</sub>").replace(/_([a-zA-Z0-9])/g, "<sub>$1</sub>");
    return s;
  }

  function renderMermaidSvg(rawSrc) {
    const src = String(rawSrc || "").trim();
    const lines = src.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("%%"));
    if (!lines.length) return "";
    const header = lines[0];
    const isLR = /\b(LR|RL)\b/i.test(header);
    const nodes = new Map();
    const edges = [];

    const ensureNode = (rawId, rawLabel) => {
      const id = rawId.trim();
      const label = (rawLabel || id).replace(/^["'\[({]+|["'\])}]+$/g, "").trim() || id;
      if (!nodes.has(id)) nodes.set(id, { id, label, level: 0 });
      else if (rawLabel) nodes.get(id).label = label;
      return id;
    };

    for (const line of lines.slice(1)) {
      const m = line.match(
        /^([A-Za-z0-9_.-]+)(?:\[([^\]]+)\]|\(([^)]+)\)|\{([^}]+)\})?\s*(?:-->|==>|-.->|->|->>)\s*(?:\|([^|]+)\|\s*)?([A-Za-z0-9_.-]+)(?:\[([^\]]+)\]|\(([^)]+)\)|\{([^}]+)\})?/
      );
      if (m) {
        const from = ensureNode(m[1], m[2] || m[3] || m[4]);
        const edgeLabel = (m[5] || "").trim();
        const to = ensureNode(m[6], m[7] || m[8] || m[9]);
        edges.push({ from, to, label: edgeLabel });
      }
    }
    if (nodes.size === 0) return "";

    for (let pass = 0; pass < nodes.size; pass++) {
      for (const e of edges) {
        const nf = nodes.get(e.from);
        const nt = nodes.get(e.to);
        if (nf && nt && nt.level <= nf.level) nt.level = nf.level + 1;
      }
    }

    const byLevel = new Map();
    for (const n of nodes.values()) {
      if (!byLevel.has(n.level)) byLevel.set(n.level, []);
      byLevel.get(n.level).push(n);
    }

    const boxW = 158;
    const boxH = 40;
    const gapX = isLR ? 60 : 34;
    const gapY = isLR ? 32 : 54;
    const pad = 20;
    let maxX = 300;
    let maxY = 110;

    for (const [lvl, list] of byLevel.entries()) {
      list.forEach((n, idx) => {
        n.x = isLR ? pad + lvl * (boxW + gapX) : pad + idx * (boxW + gapX);
        n.y = isLR ? pad + idx * (boxH + gapY) : pad + lvl * (boxH + gapY);
        maxX = Math.max(maxX, n.x + boxW + pad);
        maxY = Math.max(maxY, n.y + boxH + pad);
      });
    }

    let svgEdges = "";
    for (const e of edges) {
      const a = nodes.get(e.from);
      const b = nodes.get(e.to);
      if (!a || !b) continue;
      const x1 = isLR ? a.x + boxW : a.x + boxW / 2;
      const y1 = isLR ? a.y + boxH / 2 : a.y + boxH;
      const x2 = isLR ? b.x : b.x + boxW / 2;
      const y2 = isLR ? b.y + boxH / 2 : b.y;
      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2;
      svgEdges += `<path d="M ${x1} ${y1} Q ${mx} ${isLR ? y1 : my} ${x2} ${y2}" fill="none" stroke="var(--sky-bright,#60a5fa)" stroke-width="1.8" marker-end="url(#reefArrow)"/>`;
      if (e.label) {
        svgEdges += `<text x="${mx}" y="${my - 5}" text-anchor="middle" fill="var(--muted,#94a3b8)" font-size="10.5" font-family="Segoe UI,sans-serif">${escHtml(e.label)}</text>`;
      }
    }

    let svgNodes = "";
    for (const n of nodes.values()) {
      const lbl = n.label.length > 22 ? n.label.slice(0, 21) + "..." : n.label;
      svgNodes += `<g><rect x="${n.x}" y="${n.y}" width="${boxW}" height="${boxH}" rx="8" fill="var(--card,#13161d)" stroke="var(--accent,#2563eb)" stroke-width="1.5"/>` +
        `<text x="${n.x + boxW / 2}" y="${n.y + 24}" text-anchor="middle" fill="var(--text-bright,#f1f5f9)" font-size="12" font-weight="600" font-family="Segoe UI,sans-serif">${escHtml(lbl)}</text></g>`;
    }

    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${maxX} ${maxY}" style="width:100%;max-width:${maxX}px;height:auto;display:block;margin:8px auto">
      <defs><marker id="reefArrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="var(--sky-bright,#60a5fa)"/></marker></defs>
      ${svgEdges}${svgNodes}
    </svg>`;
  }

  function fileBadgeExt(name) {
    const m = String(name || "").match(/\.([a-zA-Z0-9]+)$/);
    const ext = m ? m[1].toUpperCase() : "FILE";
    return ext.slice(0, 4);
  }

  function renderInline(raw) {
    // PUA placeholders (\uE000i0\uE001) contain ZERO underscores/asterisks so __bold__ or *em* can NEVER collide!
    const slots = [];
    const stash = (html) => {
      const i = slots.length;
      slots.push(html);
      return `\uE000i${i}\uE001`;
    };

    let s = String(raw || "");

    // Inline code `...` (also supports double-backtick `` ... `` containing single backticks)
    s = s.replace(/``([^`\n]+(?:`[^`\n]+)*)``|`([^`\n]+)`/g, (_, dbl, single) => {
      const code = dbl !== undefined ? dbl : single;
      return stash(`<code>${escHtml(code)}</code>`);
    });

    // Clickable file:// links [label](file:///...#L10-L20)
    s = s.replace(/\[([^\]]+)\]\((file:\/\/[^)\s]+)\)/g, (_, label, href) => {
      if (!isSafeFileHref(href)) return escHtml(label);
      const lm = href.match(/#L(\d+)/i);
      const cleanPath = href.replace(/#L\d+(?:-L?\d+)?$/i, "");
      const extTag = fileBadgeExt(label);
      return stash(
        `<a class="file-chip file-link" data-href="${escHtml(cleanPath)}" data-line="${lm ? lm[1] : ""}" title="${escHtml(href)}"><span class="fc-ext">${escHtml(extTag)}</span><span>${escHtml(label)}</span></a>`
      );
    });

    // Standard HTTP/HTTPS markdown links (strictly reject javascript:, data:, vbscript:)
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, url) => {
      if (isSafeHttpUrl(url)) {
        return stash(
          `<a class="md-link" href="${escHtml(url)}" target="_blank" rel="noopener noreferrer">${escHtml(label)}</a>`
        );
      }
      return stash(`<span>${escHtml(label)}</span>`);
    });

    // Inline math $...$ (avoid currency like $100)
    s = s.replace(/\$([^$\n]*[A-Za-z\\^_=+\-*/][^$\n]*)\$/g, (_, expr) =>
      stash(`<span class="math-inline">${renderLatexInline(expr)}</span>`)
    );

    s = escHtml(s);
    s = s.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/(^|[^\w])__([^_\n]+)__(?=[^\w]|$)/g, "$1<strong>$2</strong>");
    s = s.replace(/\*([^*\n]+)\*/g, "<em>$1</em>");
    s = s.replace(/~~([^~\n]+)~~/g, "<del>$1</del>");
    s = s.replace(/\uE000i(\d+)\uE001/g, (_, i) => slots[Number(i)] || "");
    return s;
  }

  function renderCodeCard(lang, code) {
    const cleanLang = String(lang || "text").trim() || "text";
    if (cleanLang.toLowerCase() === "mermaid") {
      const svg = renderMermaidSvg(code);
      return `<div class="mermaid-box">
        <div class="mermaid-hd">
          <span>mermaid</span>
          <div class="code-actions">
            <button type="button" class="code-btn copy-code-btn" data-raw="${encodeURIComponent(code)}">Copy</button>
          </div>
        </div>
        ${svg || `<pre><code>${escHtml(code)}</code></pre>`}
        <details class="mermaid-src"><summary>Source</summary><pre><code>${escHtml(code)}</code></pre></details>
      </div>`;
    }
    const highlighted = highlightCode(code, cleanLang);
    return `<div class="code-card">
      <div class="code-hd">
        <span class="code-lang">${escHtml(cleanLang)}</span>
        <div class="code-actions">
          <button type="button" class="code-btn wrap-code-btn">Wrap</button>
          <button type="button" class="code-btn copy-code-btn" data-raw="${encodeURIComponent(code)}">Copy</button>
        </div>
      </div>
      <pre><code class="lang-${escHtml(cleanLang.toLowerCase())}">${highlighted}</code></pre>
    </div>`;
  }

  function isTableSepLine(line) {
    const t = line.trim();
    if (!t.includes("|") || !t.includes("-")) return false;
    const stripped = t.replace(/^\|/, "").replace(/\|$/, "");
    const cells = stripped.split("|");
    return cells.length >= 1 && cells.every((c) => /^\s*:?-{2,}:?\s*$/.test(c));
  }

  function splitTableRow(line) {
    let t = line.trim();
    if (t.startsWith("|")) t = t.slice(1);
    if (t.endsWith("|")) t = t.slice(0, -1);
    return t.split("|").map((c) => c.trim());
  }

  function renderRichMarkdown(md) {
    const rawText = String(md || "").trim();
    if (!rawText) return "";

    if ((rawText.startsWith("{") && rawText.endsWith("}")) || (rawText.startsWith("[") && rawText.endsWith("]"))) {
      try {
        const parsed = JSON.parse(rawText);
        return renderCodeCard("json", JSON.stringify(parsed, null, 2));
      } catch {}
    }

    const lines = String(md || "").replace(/\r\n/g, "\n").split("\n");
    const out = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];
      const trim = line.trim();

      if (!trim) {
        i++;
        continue;
      }

      const fenceMatch = trim.match(/^(`{3,}|~{3,})([a-zA-Z0-9_+-]*)/);
      if (fenceMatch) {
        const fence = fenceMatch[1];
        const lang = fenceMatch[2] || "text";
        const buf = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith(fence)) {
          buf.push(lines[i]);
          i++;
        }
        if (i < lines.length) i++;
        out.push(renderCodeCard(lang, buf.join("\n")));
        continue;
      }

      if (trim.startsWith("$$")) {
        if (trim.length > 4 && trim.endsWith("$$")) {
          out.push(`<div class="math-block">${renderLatexInline(trim.slice(2, -2))}</div>`);
          i++;
          continue;
        }
        const buf = [trim.slice(2)];
        i++;
        while (i < lines.length && !lines[i].trim().endsWith("$$")) {
          buf.push(lines[i]);
          i++;
        }
        if (i < lines.length) {
          buf.push(lines[i].trim().slice(0, -2));
          i++;
        }
        out.push(`<div class="math-block">${renderLatexInline(buf.join(" "))}</div>`);
        continue;
      }

      const hMatch = trim.match(/^(#{1,4})\s+(.+)$/);
      if (hMatch) {
        const lvl = hMatch[1].length;
        out.push(`<h${lvl}>${renderInline(hMatch[2])}</h${lvl}>`);
        i++;
        continue;
      }

      if (/^([-*_])\1{2,}$/.test(trim)) {
        out.push("<hr>");
        i++;
        continue;
      }

      if (trim.includes("|") && i + 1 < lines.length && isTableSepLine(lines[i + 1])) {
        const headers = splitTableRow(line);
        const aligns = splitTableRow(lines[i + 1]).map((c) => {
          if (c.startsWith(":") && c.endsWith(":")) return "center";
          if (c.endsWith(":")) return "right";
          return "left";
        });
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
          rows.push(splitTableRow(lines[i]));
          i++;
        }
        const thHtml = headers
          .map((h, ci) => `<th style="text-align:${aligns[ci] || "left"}">${renderInline(h)}</th>`)
          .join("");
        const tbHtml = rows
          .map(
            (r) =>
              `<tr>${headers
                .map((_, ci) => `<td style="text-align:${aligns[ci] || "left"}">${renderInline(r[ci] || "")}</td>`)
                .join("")}</tr>`
          )
          .join("");
        out.push(`<div class="md-table-wrap"><table class="md-table"><thead><tr>${thHtml}</tr></thead><tbody>${tbHtml}</tbody></table></div>`);
        continue;
      }

      if (trim.startsWith(">")) {
        const qLines = [];
        while (i < lines.length && lines[i].trim().startsWith(">")) {
          qLines.push(lines[i].trim().replace(/^>\s?/, ""));
          i++;
        }
        const alertM = qLines[0].match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i);
        if (alertM) {
          const kind = alertM[1].toUpperCase();
          const bodyLines = [alertM[2], ...qLines.slice(1)].filter(Boolean);
          out.push(
            `<div class="alert-box ${kind.toLowerCase()}"><div class="alert-title">${kind}</div><div>${bodyLines.map(renderInline).join("<br>")}</div></div>`
          );
        } else {
          out.push(`<blockquote class="md-quote">${qLines.map(renderInline).join("<br>")}</blockquote>`);
        }
        continue;
      }

      if (/^[-*+]\s+/.test(trim)) {
        const items = [];
        while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
          const content = lines[i].replace(/^\s*[-*+]\s+/, "");
          const chk = content.match(/^\[(x|X| )\]\s+(.*)$/);
          if (chk) {
            const done = chk[1].toLowerCase() === "x";
            items.push(`<li class="task-li"><span class="task-box ${done ? "done" : ""}">${done ? "✓" : ""}</span><span>${renderInline(chk[2])}</span></li>`);
          } else {
            items.push(`<li>${renderInline(content)}</li>`);
          }
          i++;
        }
        out.push(`<ul class="md-list">${items.join("")}</ul>`);
        continue;
      }

      if (/^\d+\.\s+/.test(trim)) {
        const items = [];
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
          const content = lines[i].replace(/^\s*\d+\.\s+/, "");
          items.push(`<li>${renderInline(content)}</li>`);
          i++;
        }
        out.push(`<ol class="md-list">${items.join("")}</ol>`);
        continue;
      }

      const pLines = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^(`{3,}|~{3,}|#{1,4}\s|>\s?|[-*+]\s|\d+\.\s|\$\$|([-*_])\1{2,}$)/.test(lines[i].trim()) &&
        !(lines[i].includes("|") && i + 1 < lines.length && isTableSepLine(lines[i + 1]))
      ) {
        pLines.push(renderInline(lines[i]));
        i++;
      }
      if (pLines.length) {
        out.push(`<p class="md-p">${pLines.join("<br>")}</p>`);
      } else {
        i++;
      }
    }

    return out.join("\n");
  }

  const api = {
    escHtml,
    isSafeHttpUrl,
    isSafeFileHref,
    highlightJson,
    highlightDiff,
    highlightCode,
    renderLatexInline,
    renderMermaidSvg,
    renderInline,
    renderCodeCard,
    renderRichMarkdown,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.ReefFormatter = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
