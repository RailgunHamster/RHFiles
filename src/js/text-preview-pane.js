// Text inspector, including JSON, sandboxed HTML, syntax highlighting and Markdown.
let _jsonPreview = null;
let _htmlPreview = null;
const TEXT_PREVIEW_MAX_CHARS = 40000;
const TEXT_PREVIEW_MAX_LINES = 1200;
function truncatePreviewText(value) {
  const source = String(value == null ? '' : value);
  let end = Math.min(source.length, TEXT_PREVIEW_MAX_CHARS);
  let lines = 1;
  for (let i = 0; i < end; i++) {
    if (source.charCodeAt(i) === 10 && ++lines > TEXT_PREVIEW_MAX_LINES) {
      end = i;
      break;
    }
  }
  return { text: source.slice(0, end), truncated: end < source.length, totalChars: source.length };
}

// --- lightweight, dependency-free syntax highlighting ---
// Tokens are escaped one at a time so previewed files can never inject markup.
const PREVIEW_LANGUAGES = Object.freeze({
  js: ['javascript', 'JavaScript', 'code'], jsx: ['javascript', 'JavaScript JSX', 'code'], mjs: ['javascript', 'JavaScript', 'code'], cjs: ['javascript', 'JavaScript', 'code'],
  ts: ['typescript', 'TypeScript', 'code'], tsx: ['typescript', 'TypeScript TSX', 'code'],
  rs: ['rust', 'Rust', 'code'], py: ['python', 'Python', 'code'], pyw: ['python', 'Python', 'code'],
  c: ['c', 'C', 'code'], h: ['c', 'C Header', 'code'], cpp: ['cpp', 'C++', 'code'], cc: ['cpp', 'C++', 'code'], cxx: ['cpp', 'C++', 'code'], hpp: ['cpp', 'C++ Header', 'code'], hxx: ['cpp', 'C++ Header', 'code'],
  cs: ['csharp', 'C#', 'code'], java: ['java', 'Java', 'code'], go: ['go', 'Go', 'code'], rb: ['ruby', 'Ruby', 'code'], php: ['php', 'PHP', 'code'],
  swift: ['swift', 'Swift', 'code'], kt: ['kotlin', 'Kotlin', 'code'], kts: ['kotlin', 'Kotlin', 'code'], dart: ['dart', 'Dart', 'code'], lua: ['lua', 'Lua', 'code'], vim: ['vim', 'Vim Script', 'code'],
  sh: ['shell', 'Shell', 'code'], bash: ['shell', 'Bash', 'code'], zsh: ['shell', 'Zsh', 'code'], ps1: ['powershell', 'PowerShell', 'code'], bat: ['batch', 'Batch', 'code'], cmd: ['batch', 'Batch', 'code'],
  sql: ['sql', 'SQL', 'code'], dockerfile: ['dockerfile', 'Dockerfile', 'code'], makefile: ['makefile', 'Makefile', 'code'],
  json: ['json', 'JSON', 'json'], jsonc: ['jsonc', 'JSON with Comments', 'json'],
  html: ['markup', 'HTML', 'markup'], htm: ['markup', 'HTML', 'markup'], xhtml: ['markup', 'HTML', 'markup'], xml: ['markup', 'XML', 'markup'], svg: ['markup', 'SVG', 'markup'], xaml: ['markup', 'XAML', 'markup'], vue: ['markup', 'Vue', 'markup'], svelte: ['markup', 'Svelte', 'markup'],
  css: ['css', 'CSS', 'css'], scss: ['css', 'SCSS', 'css'], sass: ['css', 'Sass', 'css'], less: ['css', 'Less', 'css'],
  yaml: ['config', 'YAML', 'config'], yml: ['config', 'YAML', 'config'], toml: ['config', 'TOML', 'config'], ini: ['config', 'INI', 'config'], cfg: ['config', 'Config', 'config'], conf: ['config', 'Config', 'config'], env: ['config', 'Environment', 'config'], properties: ['config', 'Properties', 'config'], lock: ['config', 'Lock File', 'config'], gitignore: ['config', 'Git Ignore', 'config'], editorconfig: ['config', 'EditorConfig', 'config'],
  log: ['log', 'Log', 'log'], md: ['markdown', 'Markdown', 'markdown'], markdown: ['markdown', 'Markdown', 'markdown'],
  txt: ['text', 'Text', 'plain'], csv: ['text', 'CSV', 'plain'], tsv: ['text', 'TSV', 'plain'],
});

function _keywordSet(words) {
  return new Set(words.split(/\s+/).filter(Boolean));
}

const PREVIEW_KEYWORDS = Object.freeze({
  javascript: _keywordSet('as async await break case catch class const continue debugger default delete do else export extends false finally for from function get if import in instanceof let new null of return set static super switch this throw true try typeof undefined var void while with yield'),
  typescript: _keywordSet('abstract any as asserts async await bigint boolean break case catch class const constructor continue declare default delete do else enum export extends false finally for from function get if implements import in infer instanceof interface is keyof let module namespace never new null number object of override private protected public readonly require return set static string super switch symbol this throw true try type typeof undefined unique unknown var void while with yield'),
  rust: _keywordSet('Self as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self static struct super trait true type unsafe use where while None Some Ok Err'),
  python: _keywordSet('False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return self try while with yield'),
  c: _keywordSet('auto break case char const continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while true false null'),
  cpp: _keywordSet('alignas alignof and asm auto bool break case catch char class const constexpr consteval constinit continue co_await co_return co_yield decltype default delete do double dynamic_cast else enum explicit export extern false float for friend goto if inline int long mutable namespace new noexcept nullptr operator override private protected public register reinterpret_cast requires return short signed sizeof static static_assert static_cast struct switch template this thread_local throw true try typedef typeid typename union unsigned using virtual void volatile while'),
  csharp: _keywordSet('abstract as async await base bool break byte case catch char checked class const continue decimal default delegate do double else enum event explicit extern false finally fixed float for foreach get goto if implicit in int interface internal is lock long namespace new null object operator out override params private protected public readonly record ref return sbyte sealed set short sizeof stackalloc static string struct switch this throw true try typeof uint ulong unchecked unsafe ushort using var virtual void volatile while yield'),
  java: _keywordSet('abstract assert boolean break byte case catch char class const continue default do double else enum exports extends false final finally float for if implements import instanceof int interface long module native new null package private protected public requires return short static strictfp super switch synchronized this throw throws transient true try var void volatile while'),
  go: _keywordSet('break case chan const continue default defer else fallthrough false for func go goto if import interface map nil package range return select struct switch true type var'),
  ruby: _keywordSet('BEGIN END alias and begin break case class def defined do else elsif end ensure false for if in module next nil not or redo rescue retry return self super then true undef unless until when while yield'),
  php: _keywordSet('abstract and array as break callable case catch class clone const continue declare default die do echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile eval exit extends final finally fn for foreach function global goto if implements include include_once instanceof insteadof interface isset list match namespace new null or print private protected public readonly require require_once return static switch throw trait true try unset use var while xor yield'),
  swift: _keywordSet('associatedtype break case catch class continue convenience default defer deinit do dynamic else enum extension fallthrough false fileprivate final for func get guard if import in indirect init inout internal is lazy let mutating nil nonmutating open operator override private protocol public repeat required rethrows return self set some static struct subscript super switch throw throws true try typealias var weak where while'),
  kotlin: _keywordSet('as break class continue do else false for fun if in interface is null object package return super this throw true try typealias typeof val var when while by catch constructor delegate dynamic field file finally get import init param property receiver set setparam where'),
  dart: _keywordSet('abstract as assert async await break case catch class const continue covariant default deferred do dynamic else enum export extends extension external factory false final finally for function get hide if implements import in interface is late library mixin new null on operator part required rethrow return set show static super switch sync this throw true try typedef var void while with yield'),
  lua: _keywordSet('and break do else elseif end false for function goto if in local nil not or repeat return then true until while'),
  shell: _keywordSet('case do done elif else esac export fi for function if in local readonly return select shift then time trap true false until while'),
  powershell: _keywordSet('begin break catch class continue data do dynamicparam else elseif end enum exit filter finally for foreach from function hidden if in param process return static switch throw trap try until using var while true false null'),
  batch: _keywordSet('call choice cls copy del do echo else endlocal errorlevel exist exit for goto if in move not pause rem ren set setlocal shift start title type'),
  sql: _keywordSet('add all alter and any as asc backup begin between by case check column constraint create database default delete desc distinct drop else end exists foreign from full group having in index inner insert into is join key left like limit not null on or order outer primary procedure right rownum select set table top truncate union unique update values view when where with'),
  dockerfile: _keywordSet('add arg cmd copy entrypoint env expose from healthcheck label maintainer onbuild run shell stopsignal user volume workdir as'),
  makefile: _keywordSet('define else endef endif export ifdef ifeq ifndef ifneq include override private sinclude undefine unexport vpath'),
  vim: _keywordSet('autocmd call command echo else elseif endfor endif endfunction endtry endwhile execute for function if let return set try while'),
  css: _keywordSet('and from important in not only or to var calc clamp min max url rgb rgba hsl hsla inherit initial revert unset none auto'),
  config: _keywordSet('true false null none yes no on off'),
  json: _keywordSet('true false null'),
  jsonc: _keywordSet('true false null'),
});

function getPreviewLanguage(ext, fileName) {
  const normalized = String(ext || '').toLowerCase().replace(/^\./, '');
  const base = String(fileName || '').toLowerCase().split(/[\\/]/).pop();
  let key = normalized;
  if (base === 'dockerfile' || base.startsWith('dockerfile.')) key = 'dockerfile';
  else if (base === 'makefile' || base.startsWith('makefile.')) key = 'makefile';
  else if (base === '.gitignore' || base === '.gitattributes') key = 'gitignore';
  else if (base === '.editorconfig') key = 'editorconfig';
  else if (base === '.env' || base.startsWith('.env.')) key = 'env';
  const info = PREVIEW_LANGUAGES[key];
  if (info) return { id: info[0], label: info[1], family: info[2] };
  return { id: 'text', label: normalized ? normalized.toUpperCase() : 'Text', family: 'plain' };
}

function renderTextPreview(text, ext, fileName) {
  const prepared = truncatePreviewText(text);
  const language = getPreviewLanguage(ext, fileName);
  const body = language.family === 'markdown'
    ? '<div class="preview-text markdown-preview">' + renderMarkdown(prepared.text) + '</div>'
    : '<pre class="preview-text">' + syntaxHighlight(prepared.text, ext, fileName) + '</pre>';
  const truncated = prepared.truncated
    ? '<span class="preview-truncated" title="' + esc(t('preview.truncatedDetail', {count: prepared.totalChars})) + '">' + esc(t('preview.truncated')) + '</span>'
    : '';
  return '<div class="preview-code-shell preview-lang-' + esc(language.id) + '">' +
    '<div class="preview-code-toolbar"><span class="preview-language">' + esc(language.label) + '</span>' + truncated + '</div>' +
    body + '</div>';
}

function jsonPreviewState() {
  const preview = _jsonPreview;
  return preview?.current() ? { open: true, mode: preview.mode, treeError: preview.result?.error ?? null } : { open: false };
}

function setJsonPreviewMode(mode) {
  const preview = _jsonPreview;
  if (!preview?.current() || !['source', 'tree'].includes(mode)) throw Error(t('preview.json.unavailable'));
  if (mode === 'tree' && !preview.result) {
    preview.result = RHFilesJsonTree.parse(preview.text, preview.truncated);
    RHFilesJsonTree.mount(preview.tree, preview.result, {
      count: count => t('group.items', { count }),
      previous: t('preview.json.previous'), next: t('preview.json.next'),
      incomplete: t('preview.json.incomplete'), invalid: t('preview.json.invalid'), limit: t('preview.json.limit'),
    });
  }
  preview.mode = mode;
  preview.source.hidden = mode !== 'source';
  preview.tree.hidden = mode !== 'tree';
  for (const [value, button] of preview.buttons) button.setAttribute('aria-pressed', String(value === mode));
  return jsonPreviewState();
}

function mountJsonPreview(content, preview, file, token, isRight) {
  const shell = content.querySelector('.preview-code-shell');
  const source = shell.querySelector('.preview-text');
  const tree = document.createElement('div');
  tree.className = 'json-tree-view';
  tree.hidden = true;
  shell.append(tree);
  const group = document.createElement('div');
  group.className = 'preview-json-modes';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', t('preview.json.mode'));
  const buttons = new Map();
  for (const mode of ['source', 'tree']) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.jsonMode = mode;
    button.textContent = t('preview.json.' + mode);
    button.setAttribute('aria-pressed', String(mode === 'source'));
    RHFilesUI.listen(button, 'click', () => setJsonPreviewMode(mode), undefined, 'desktop.preview.json.' + mode);
    group.append(button);
    buttons.set(mode, button);
  }
  shell.querySelector('.preview-code-toolbar').append(group);
  _jsonPreview = {
    text: preview.text_content, truncated: preview.truncated === true, source, tree, buttons, mode: 'source',
    current: () => previewRequestIsCurrent(token, file.path, isRight),
  };
}

const HTML_PREVIEW_EXTENSIONS = new Set(['html', 'htm', 'xhtml']);
const HTML_PREVIEW_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src 'none'; script-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'";
const HTML_PREVIEW_BASE_STYLE = ':where(html){color-scheme:light;background:#fff;color:#1b2434;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;line-height:1.6}:where(body){margin:14px;overflow-wrap:anywhere}:where(img,svg,video,canvas,table){max-width:100%}:where(img,svg){height:auto}:where(pre){overflow:auto}';

function isHtmlPreviewExt(ext) {
  return HTML_PREVIEW_EXTENSIONS.has(String(ext || '').toLowerCase().replace(/^\./, ''));
}

function buildHtmlPreviewDocument(rawHtml, parser) {
  const text = String(rawHtml ?? '');
  const Parser = parser || (typeof DOMParser === 'function' ? DOMParser : null);
  if (Parser) {
    const doc = new Parser().parseFromString(text, 'text/html');
    for (const node of doc.querySelectorAll('script,iframe,frame,frameset,object,embed,applet,base,link,meta[http-equiv]')) node.remove();
    for (const el of doc.querySelectorAll('*')) {
      for (const attr of [...el.attributes]) {
        const name = attr.name.toLowerCase(), val = String(attr.value || '').trim();
        if (name.startsWith('on') || name === 'srcdoc') { el.removeAttribute(attr.name); continue; }
        if (name === 'href' || name === 'xlink:href') {
          if (!val.startsWith('#')) el.removeAttribute(attr.name);
          continue;
        }
        if (name === 'src' || name === 'poster' || name === 'data') {
          if (!/^data:image\//i.test(val) && !val.startsWith('#')) el.removeAttribute(attr.name);
          continue;
        }
        if (name === 'srcset') {
          const safe = val.split(',').every(part => /^data:image\//i.test(part.trim().split(/\s+/)[0] || ''));
          if (!safe) el.removeAttribute(attr.name);
          continue;
        }
        if (name === 'action' || name === 'formaction') { el.removeAttribute(attr.name); continue; }
        if (/^\s*(?:javascript|vbscript):/i.test(val)) el.removeAttribute(attr.name);
      }
    }
    const head = doc.head || doc.documentElement.insertBefore(doc.createElement('head'), doc.documentElement.firstChild);
    const baseStyle = doc.createElement('style');
    baseStyle.dataset.rhfilesHtmlBase = '1';
    baseStyle.textContent = HTML_PREVIEW_BASE_STYLE;
    const prepend = [baseStyle];
    if (!doc.querySelector('meta[name="viewport" i]')) {
      const vp = doc.createElement('meta');
      vp.name = 'viewport';
      vp.content = 'width=device-width, initial-scale=1.0';
      prepend.unshift(vp);
    }
    const csp = doc.createElement('meta');
    csp.httpEquiv = 'Content-Security-Policy';
    csp.content = HTML_PREVIEW_CSP;
    const charset = doc.createElement('meta');
    charset.setAttribute('charset', 'utf-8');
    prepend.unshift(charset, csp);
    const first = head.firstChild;
    for (const node of prepend) head.insertBefore(node, first);
    return '<!DOCTYPE html>\n' + doc.documentElement.outerHTML;
  }
  const stripped = text
    .replace(/<(script|iframe|frame|frameset|object|embed|applet)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(script|iframe|frame|frameset|object|embed|applet|base|link)\b[^>]*\/?>/gi, '')
    .replace(/<meta\b[^>]*http-equiv\s*=[^>]*>/gi, '')
    .replace(/\s+on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\b(?:javascript|vbscript):/gi, 'blocked:');
  const inject = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${HTML_PREVIEW_CSP}"><meta name="viewport" content="width=device-width, initial-scale=1.0"><style data-rhfiles-html-base="1">${HTML_PREVIEW_BASE_STYLE}</style>`;
  if (/<head\b[^>]*>/i.test(stripped)) return stripped.replace(/<head\b[^>]*>/i, m => m + inject);
  return `<!DOCTYPE html><html><head>${inject}</head><body>${stripped}</body></html>`;
}

function htmlPreviewState() {
  const preview = _htmlPreview;
  return preview?.current() ? { open: true, mode: preview.mode, truncated: preview.truncated } : { open: false };
}

function setHtmlPreviewMode(mode) {
  const preview = _htmlPreview;
  if (!preview?.current() || !['preview', 'source'].includes(mode)) throw Error(t('preview.html.unavailable'));
  if (mode === 'preview' && !preview.mounted) {
    preview.frame.srcdoc = buildHtmlPreviewDocument(preview.text);
    preview.mounted = true;
  }
  preview.mode = mode;
  preview.source.hidden = mode !== 'source';
  preview.frame.hidden = mode !== 'preview';
  preview.shell.classList.toggle('preview-html-active', mode === 'preview');
  for (const [value, button] of preview.buttons) button.setAttribute('aria-pressed', String(value === mode));
  return htmlPreviewState();
}

function mountHtmlPreview(content, preview, file, token, isRight) {
  const shell = content.querySelector('.preview-code-shell');
  const source = shell.querySelector('.preview-text');
  const frame = document.createElement('iframe');
  frame.className = 'preview-html-frame';
  frame.setAttribute('sandbox', '');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.title = file.name;
  shell.append(frame);
  const group = document.createElement('div');
  group.className = 'preview-json-modes preview-html-modes';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', t('preview.html.mode'));
  const buttons = new Map();
  for (const mode of ['preview', 'source']) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.htmlMode = mode;
    button.textContent = t('preview.html.' + mode);
    button.setAttribute('aria-pressed', String(mode === 'preview'));
    RHFilesUI.listen(button, 'click', () => setHtmlPreviewMode(mode), undefined, 'desktop.preview.html.' + mode);
    group.append(button);
    buttons.set(mode, button);
  }
  shell.querySelector('.preview-code-toolbar').append(group);
  _htmlPreview = {
    text: preview.text_content, truncated: preview.truncated === true, shell, source, frame, buttons, mode: 'preview', mounted: false,
    current: () => previewRequestIsCurrent(token, file.path, isRight),
  };
  setHtmlPreviewMode('preview');
}

function _token(kind, value) {
  return '<span class="tok-' + kind + '">' + esc(value) + '</span>';
}

function _isIdentStart(ch) {
  return !!ch && /[A-Za-z_$]/.test(ch);
}

function _isIdentPart(ch) {
  return !!ch && /[A-Za-z0-9_$]/.test(ch);
}

function _readQuoted(text, start) {
  const quote = text[start];
  const triple = (quote === '"' || quote === "'") && text.slice(start, start + 3) === quote.repeat(3);
  const delimiter = triple ? quote.repeat(3) : quote;
  let i = start + delimiter.length;
  while (i < text.length) {
    if (text[i] === '\\') {
      i += Math.min(2, text.length - i);
      continue;
    }
    if (text.slice(i, i + delimiter.length) === delimiter) return i + delimiter.length;
    i++;
  }
  return text.length;
}

function _commentConfig(id) {
  if (id === 'python' || id === 'ruby' || id === 'shell' || id === 'makefile' || id === 'vim') return { line: ['#'], block: [] };
  if (id === 'powershell') return { line: ['#'], block: [['<#', '#>']] };
  if (id === 'sql') return { line: ['--'], block: [['/*', '*/']] };
  if (id === 'lua') return { line: ['--'], block: [['--[[', ']]']] };
  if (id === 'batch') return { line: ['::', 'REM '], block: [] };
  if (id === 'json') return { line: [], block: [] };
  if (id === 'jsonc') return { line: ['//'], block: [['/*', '*/']] };
  if (id === 'config') return { line: ['#', ';'], block: [] };
  return { line: ['//'], block: [['/*', '*/']] };
}

function _linePrefixIsWhitespace(text, index) {
  const lineStart = text.lastIndexOf('\n', index - 1) + 1;
  return text.slice(lineStart, index).trim() === '';
}

function _highlightCode(text, language) {
  const config = _commentConfig(language.id);
  const keywords = PREVIEW_KEYWORDS[language.id] || new Set();
  const operators = '{}[]()<>.=:+-*/%!?&|^~;,@\\';
  let output = '';
  let i = 0;
  while (i < text.length) {
    let matched = false;
    for (const pair of config.block) {
      if (text.startsWith(pair[0], i)) {
        const end = text.indexOf(pair[1], i + pair[0].length);
        const next = end < 0 ? text.length : end + pair[1].length;
        output += _token('comment', text.slice(i, next));
        i = next;
        matched = true;
        break;
      }
    }
    if (matched) continue;

    for (const marker of config.line) {
      const needsLineStart = marker === '::' || marker === 'REM ';
      const sameIgnoringCase = text.slice(i, i + marker.length).toUpperCase() === marker.toUpperCase();
      if (sameIgnoringCase && (!needsLineStart || _linePrefixIsWhitespace(text, i))) {
        const end = text.indexOf('\n', i);
        const next = end < 0 ? text.length : end;
        output += _token('comment', text.slice(i, next));
        i = next;
        matched = true;
        break;
      }
    }
    if (matched) continue;

    const ch = text[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      const next = _readQuoted(text, i);
      const raw = text.slice(i, next);
      let kind = 'string';
      if ((language.id === 'json' || language.id === 'jsonc')) {
        let after = next;
        while (/\s/.test(text[after] || '')) after++;
        if (text[after] === ':') kind = 'property';
      }
      output += _token(kind, raw);
      i = next;
      continue;
    }

    if ((language.id === 'c' || language.id === 'cpp') && ch === '#' && _linePrefixIsWhitespace(text, i)) {
      const end = text.indexOf('\n', i);
      const next = end < 0 ? text.length : end;
      output += _token('meta', text.slice(i, next));
      i = next;
      continue;
    }

    if (language.id === 'css' && ch === '@' && _isIdentStart(text[i + 1])) {
      let next = i + 2;
      while (_isIdentPart(text[next]) || text[next] === '-') next++;
      output += _token('meta', text.slice(i, next));
      i = next;
      continue;
    }

    const number = text.slice(i).match(/^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/);
    if (number) {
      output += _token('number', number[0]);
      i += number[0].length;
      continue;
    }

    if (_isIdentStart(ch)) {
      let next = i + 1;
      while (_isIdentPart(text[next]) || (language.id === 'css' && text[next] === '-')) next++;
      const word = text.slice(i, next);
      const lower = word.toLowerCase();
      let lookahead = next;
      while (/\s/.test(text[lookahead] || '')) lookahead++;
      let kind = '';
      if (keywords.has(word) || keywords.has(lower)) kind = 'keyword';
      else if (language.id === 'css' && text[lookahead] === ':') kind = 'property';
      else if (text[lookahead] === '(') kind = 'function';
      else if (/^[A-Z][A-Za-z0-9_$]*$/.test(word) && word.length > 1) kind = 'type';
      output += kind ? _token(kind, word) : esc(word);
      i = next;
      continue;
    }

    if (operators.includes(ch)) {
      let next = i + 1;
      while (next < text.length && operators.includes(text[next])) next++;
      output += _token('operator', text.slice(i, next));
      i = next;
      continue;
    }

    output += esc(ch);
    i++;
  }
  return output;
}

function _highlightMarkupTag(raw) {
  let output = '';
  let i = 0;
  let sawTagName = false;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === '"' || ch === "'") {
      const next = _readQuoted(raw, i);
      output += _token('string', raw.slice(i, next));
      i = next;
      continue;
    }
    if (/[A-Za-z_:]/.test(ch)) {
      let next = i + 1;
      while (/[A-Za-z0-9_:.-]/.test(raw[next] || '')) next++;
      const name = raw.slice(i, next);
      output += _token(sawTagName ? 'attribute' : 'tag', name);
      sawTagName = true;
      i = next;
      continue;
    }
    if ('<>/={!}?'.includes(ch)) output += _token('operator', ch);
    else output += esc(ch);
    i++;
  }
  return output;
}

function _highlightMarkup(text) {
  let output = '';
  let i = 0;
  while (i < text.length) {
    if (text.startsWith('<!--', i)) {
      const end = text.indexOf('-->', i + 4);
      const next = end < 0 ? text.length : end + 3;
      output += _token('comment', text.slice(i, next));
      i = next;
      continue;
    }
    if (text.startsWith('<![CDATA[', i)) {
      const end = text.indexOf(']]>', i + 9);
      const next = end < 0 ? text.length : end + 3;
      output += _token('meta', text.slice(i, next));
      i = next;
      continue;
    }
    if (text[i] !== '<') {
      const next = text.indexOf('<', i);
      const end = next < 0 ? text.length : next;
      output += esc(text.slice(i, end));
      i = end;
      continue;
    }
    let next = i + 1;
    let quote = '';
    while (next < text.length) {
      const ch = text[next];
      if (quote) {
        if (ch === '\\') next++;
        else if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '>') { next++; break; }
      next++;
    }
    const raw = text.slice(i, next);
    output += /^<!doctype/i.test(raw) || raw.startsWith('<?') ? _token('meta', raw) : _highlightMarkupTag(raw);
    i = next;
  }
  return output;
}

function _highlightConfig(text) {
  return String(text).split(/\r?\n/).map(line => {
    const trimmed = line.trimStart();
    if (trimmed.startsWith('#') || trimmed.startsWith(';') || trimmed.startsWith('//')) return _token('comment', line);
    if (/^\s*\[[^\]]+\]\s*$/.test(line) || /^\s*(---|\.\.\.)\s*$/.test(line)) return _token('meta', line);
    const match = line.match(/^(\s*(?:-\s+)?(?:export\s+)?)([A-Za-z_][A-Za-z0-9_.-]*)(\s*)(=|:)(.*)$/);
    if (!match) return _highlightCode(line, { id: 'config' });
    return esc(match[1]) + _token('property', match[2]) + esc(match[3]) + _token('operator', match[4]) + _highlightCode(match[5], { id: 'config' });
  }).join('\n');
}

function _highlightLog(text) {
  const tokenPattern = /\b(?:TRACE|DEBUG|INFO|NOTICE|WARN(?:ING)?|ERROR|FATAL|CRITICAL|PANIC|SUCCESS|PASS|FAIL(?:ED)?)\b|\b\d{4}-\d{2}-\d{2}(?:[T ][0-9:.+\-Z]+)?\b|\b(?:0x[0-9a-f]+|\d+(?:\.\d+)?)\b/gi;
  let output = '';
  let index = 0;
  for (const match of String(text).matchAll(tokenPattern)) {
    output += esc(text.slice(index, match.index));
    const upper = match[0].toUpperCase();
    let kind = 'number';
    if (/^(ERROR|FATAL|CRITICAL|PANIC|FAIL|FAILED)$/.test(upper)) kind = 'error';
    else if (/^WARN/.test(upper)) kind = 'warning';
    else if (/^(INFO|NOTICE)$/.test(upper)) kind = 'info';
    else if (/^(SUCCESS|PASS)$/.test(upper)) kind = 'string';
    else if (/^(TRACE|DEBUG)$/.test(upper)) kind = 'comment';
    else if (/^\d{4}-\d{2}-\d{2}/.test(match[0])) kind = 'meta';
    output += _token(kind, match[0]);
    index = match.index + match[0].length;
  }
  return output + esc(text.slice(index));
}

function syntaxHighlight(text, ext, fileName) {
  const source = String(text == null ? '' : text);
  const language = getPreviewLanguage(ext, fileName);
  if (language.family === 'markup') return _highlightMarkup(source);
  if (language.family === 'config') return _highlightConfig(source);
  if (language.family === 'log') return _highlightLog(source);
  if (language.family === 'code' || language.family === 'json' || language.family === 'css') return _highlightCode(source, language);
  return esc(source);
}

// --- markdown rendering ---
function renderMarkdown(text) {
  let html = esc(text);
  html = html.replace(/^### (.+)$/gm, '<h3 class="md-heading" style="margin:8px 0 4px;font-size:14px;">$1</h3>');
  html = html.replace(/^## (.+)$/gm, '<h2 class="md-heading" style="margin:10px 0 4px;font-size:15px;">$1</h2>');
  html = html.replace(/^# (.+)$/gm, '<h1 class="md-heading" style="margin:12px 0 6px;font-size:17px;">$1</h1>');
  html = html.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/\*(.+?)\*/g, '<em>$1</em>');
  html = html.replace(/`([^`]+)`/g, '<code class="md-inline-code">$1</code>');
  html = html.replace(/^\- (.+)$/gm, '<div style="padding-left:16px;">&#8226; $1</div>');
  html = html.replace(/^\* (.+)$/gm, '<div style="padding-left:16px;">&#8226; $1</div>');
  html = html.replace(/^\d+\. (.+)$/gm, '<div style="padding-left:16px;">&#8226; $1</div>');
  html = html.replace(/^&gt; (.+)$/gm, '<blockquote class="md-quote">$1</blockquote>');
  html = html.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="#" class="md-link">$1</a>');
  html = html.replace(/^---$/gm, '<hr style="border:none;border-top:1px solid var(--border);margin:8px 0;">');
  html = html.replace(/\n/g, '<br>');
  return html;
}

function resetTextPreview(){
  _jsonPreview = null;
  _htmlPreview = null;
}
