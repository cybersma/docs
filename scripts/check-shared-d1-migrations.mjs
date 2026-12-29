#!/usr/bin/env node
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const SHARED_D1_DATABASE_NAME = 'cybersma-saas-shared';
export const RESERVED_PREFIXES = new Set(['d1', 'sqlite', 'sys', 'cybersma', 'platform', 'shared']);
const PREFIX_PATTERN = /^[a-z][a-z0-9]{1,11}$/;
const ALLOW_GLOBAL_MARKER = /shared-d1\s*:\s*allow-global/i;

export function validatePrefix(prefix) {
  const value = String(prefix || '').trim();
  const errors = [];
  if (!PREFIX_PATTERN.test(value)) {
    errors.push(`Prefix "${value}" không hợp lệ. Phải khớp /^[a-z][a-z0-9]{1,11}$/ (chữ thường, 2–12 ký tự).`);
    return { ok: false, errors };
  }
  if (RESERVED_PREFIXES.has(value)) {
    errors.push(`Prefix "${value}" thuộc danh sách reserved và không được phép dùng trên Shared D1.`);
    return { ok: false, errors };
  }
  return { ok: true, errors };
}

function unquoteIdentifier(raw) {
  let ident = String(raw || '').trim();
  if (ident.includes('.')) {
    ident = ident.split('.').pop().trim();
  }
  if (
    (ident.startsWith('"') && ident.endsWith('"'))
    || (ident.startsWith('`') && ident.endsWith('`'))
    || (ident.startsWith('[') && ident.endsWith(']'))
  ) {
    ident = ident.slice(1, -1);
  }
  return ident.trim();
}

function isPrefixed(name, prefix) {
  const lower = name.toLowerCase();
  if (lower === 'd1_migrations' || lower.startsWith('sqlite_')) return false;
  return lower.startsWith(`${prefix}_`);
}

function sanitizeSqlPreservingLines(sql) {
  let out = '';
  let i = 0;
  const len = sql.length;
  while (i < len) {
    const ch = sql[i];
    const next = sql[i + 1];
    // Single-line comment
    if (ch === '-' && next === '-') {
      while (i < len && sql[i] !== '\n') {
        out += ' ';
        i += 1;
      }
      continue;
    }
    // Block comment
    if (ch === '/' && next === '*') {
      out += '  ';
      i += 2;
      while (i < len && !(sql[i] === '*' && sql[i + 1] === '/')) {
        out += sql[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      if (i < len) {
        out += '  ';
        i += 2;
      }
      continue;
    }
    // Single-quoted string literal
    if (ch === "'") {
      out += "''";
      i += 1;
      while (i < len) {
        if (sql[i] === "'" && sql[i + 1] === "'") {
          out += '  ';
          i += 2;
          continue;
        }
        if (sql[i] === "'") {
          i += 1;
          break;
        }
        out += sql[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) {
    if (text[i] === '\n') line += 1;
  }
  return line;
}

function extractBalancedBody(text, openParenIndex) {
  let depth = 0;
  for (let i = openParenIndex; i < text.length; i += 1) {
    if (text[i] === '(') depth += 1;
    else if (text[i] === ')') {
      depth -= 1;
      if (depth === 0) return text.slice(openParenIndex + 1, i);
    }
  }
  return null;
}

function hasAllowGlobalAnnotation(rawLines, startLine, endLine) {
  const from = Math.max(0, startLine - 3);
  const to = Math.min(rawLines.length - 1, endLine - 1);
  for (let i = from; i <= to; i += 1) {
    if (ALLOW_GLOBAL_MARKER.test(rawLines[i] || '')) return true;
  }
  return false;
}

const IDENT_PART = '(?:"[^"]+"|`[^`]+`|\\[[^\\]]+\\]|[A-Za-z_][A-Za-z0-9_]*)';
const QUAL_IDENT = `(${IDENT_PART}(?:\\s*\\.\\s*${IDENT_PART})?)`;

export function validateSharedD1Sql(sql, prefix, filename = '<inline>') {
  const prefixCheck = validatePrefix(prefix);
  if (!prefixCheck.ok) return prefixCheck;

  const raw = String(sql || '');
  const rawLines = raw.split(/\r?\n/);
  const cleaned = sanitizeSqlPreservingLines(raw);
  const errors = [];

  const ddlPatterns = [
    { kind: 'CREATE TABLE', regex: new RegExp(`\\bCREATE\\s+(?:TEMP(?:ORARY)?\\s+)?TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${QUAL_IDENT}`, 'gi') },
    { kind: 'CREATE INDEX', regex: new RegExp(`\\bCREATE\\s+(?:UNIQUE\\s+)?INDEX\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${QUAL_IDENT}`, 'gi') },
    { kind: 'CREATE VIEW', regex: new RegExp(`\\bCREATE\\s+(?:TEMP(?:ORARY)?\\s+)?VIEW\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${QUAL_IDENT}`, 'gi') },
    { kind: 'CREATE TRIGGER', regex: new RegExp(`\\bCREATE\\s+(?:TEMP(?:ORARY)?\\s+)?TRIGGER\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${QUAL_IDENT}`, 'gi') },
    { kind: 'ALTER TABLE', regex: new RegExp(`\\bALTER\\s+TABLE\\s+${QUAL_IDENT}`, 'gi') },
    { kind: 'DROP TABLE', regex: new RegExp(`\\bDROP\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?${QUAL_IDENT}`, 'gi') },
    { kind: 'DROP INDEX', regex: new RegExp(`\\bDROP\\s+INDEX\\s+(?:IF\\s+EXISTS\\s+)?${QUAL_IDENT}`, 'gi') },
    { kind: 'DROP VIEW', regex: new RegExp(`\\bDROP\\s+VIEW\\s+(?:IF\\s+EXISTS\\s+)?${QUAL_IDENT}`, 'gi') },
    { kind: 'DROP TRIGGER', regex: new RegExp(`\\bDROP\\s+TRIGGER\\s+(?:IF\\s+EXISTS\\s+)?${QUAL_IDENT}`, 'gi') },
  ];

  for (const { kind, regex } of ddlPatterns) {
    let match;
    while ((match = regex.exec(cleaned)) !== null) {
      const name = unquoteIdentifier(match[1]);
      const line = lineNumberAt(cleaned, match.index);
      if (!isPrefixed(name, prefix)) {
        errors.push(`${filename}:${line}: ${kind} "${name}" phải bắt đầu bằng prefix "${prefix}_".`);
      }
      if (kind === 'CREATE TABLE') {
        const afterName = cleaned.slice(match.index + match[0].length);
        const leadingWs = afterName.match(/^\s*/)?.[0] || '';
        const nextChar = afterName[leadingWs.length];
        if (nextChar === '(') {
          const openIndex = match.index + match[0].length + leadingWs.length;
          const body = extractBalancedBody(cleaned, openIndex);
          if (body !== null) {
            const endLine = lineNumberAt(cleaned, openIndex + body.length + 1);
            const isMigrationsTable = name.toLowerCase() === `${prefix}_d1_migrations`;
            const allowGlobal = hasAllowGlobalAnnotation(rawLines, line, endLine);
            if (!isMigrationsTable && !allowGlobal && !/\bworkspace_id\b/i.test(body)) {
              errors.push(`${filename}:${line}: CREATE TABLE "${name}" thiếu cột "workspace_id" (thêm "-- shared-d1:allow-global" nếu thực sự là bảng metadata toàn cục).`);
            }
          }
        }
      }
    }
  }

  const fkRegex = new RegExp(`\\bREFERENCES\\s+${QUAL_IDENT}`, 'gi');
  let fkMatch;
  while ((fkMatch = fkRegex.exec(cleaned)) !== null) {
    const target = unquoteIdentifier(fkMatch[1]);
    const line = lineNumberAt(cleaned, fkMatch.index);
    if (!isPrefixed(target, prefix)) {
      errors.push(`${filename}:${line}: FOREIGN KEY REFERENCES "${target}" không được trỏ ra ngoài prefix "${prefix}_".`);
    }
  }

  const pragmaRegex = /\bPRAGMA\s+(?:[A-Za-z_][A-Za-z0-9_]*\s*\.\s*)?([A-Za-z_][A-Za-z0-9_]*)\s*=/gi;
  let pragmaMatch;
  while ((pragmaMatch = pragmaRegex.exec(cleaned)) !== null) {
    const line = lineNumberAt(cleaned, pragmaMatch.index);
    errors.push(`${filename}:${line}: Không được phép chạy "PRAGMA ${pragmaMatch[1]} =" trên Shared D1.`);
  }

  return { ok: errors.length === 0, errors };
}

function stripJsoncComments(text) {
  let out = '';
  let i = 0;
  let inString = false;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (inString) {
      out += ch;
      if (ch === '\\' && i + 1 < text.length) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === '"') inString = false;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function stripTomlComments(line) {
  let inDouble = false;
  let inSingle = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"' && !inSingle && line[i - 1] !== '\\') inDouble = !inDouble;
    else if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '#' && !inDouble && !inSingle) return line.slice(0, i);
  }
  return line;
}

function parseTomlD1Blocks(content) {
  const blocks = [];
  let current = null;
  for (const rawLine of String(content || '').split(/\r?\n/)) {
    const line = stripTomlComments(rawLine).trim();
    if (!line) continue;
    const header = line.match(/^\[\[\s*([^\]]+)\s*\]\]$/) || line.match(/^\[\s*([^\]]+)\s*\]$/);
    if (header) {
      if (header[1].trim() === 'd1_databases') {
        current = {};
        blocks.push(current);
      } else {
        current = null;
      }
      continue;
    }
    if (!current) continue;
    const kv = line.match(/^([A-Za-z0-9_]+)\s*=\s*(.+)$/);
    if (!kv) continue;
    const value = kv[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      current[kv[1]] = value.slice(1, -1);
    } else {
      current[kv[1]] = value;
    }
  }
  return blocks;
}

function parseWranglerD1Blocks(content, filename) {
  const lower = String(filename || '').toLowerCase();
  if (lower.endsWith('.json') || lower.endsWith('.jsonc') || String(content || '').trim().startsWith('{')) {
    const cleaned = stripJsoncComments(String(content || '')).replace(/,\s*([}\]])/g, '$1');
    const parsed = JSON.parse(cleaned);
    return Array.isArray(parsed?.d1_databases) ? parsed.d1_databases : [];
  }
  return parseTomlD1Blocks(content);
}

export function validateWranglerSharedD1Config(content, prefix, filename = 'wrangler.toml', options = {}) {
  const prefixCheck = validatePrefix(prefix);
  if (!prefixCheck.ok) return prefixCheck;

  const { requireShared = false } = options;
  const expectedTable = `${prefix}_d1_migrations`;
  const errors = [];

  let blocks;
  try {
    blocks = parseWranglerD1Blocks(content, filename);
  } catch (error) {
    return {
      ok: false,
      errors: [`${filename}: Không thể parse cấu hình Wrangler (${error.message || error}).`],
    };
  }

  const sharedBlocks = blocks.filter(block => block?.database_name === SHARED_D1_DATABASE_NAME);
  if (requireShared && sharedBlocks.length === 0) {
    errors.push(`${filename}: Phải khai báo [[d1_databases]] với database_name = "${SHARED_D1_DATABASE_NAME}".`);
  }

  for (const block of sharedBlocks) {
    const actualTable = String(block.migrations_table || '').trim();
    if (!actualTable) {
      errors.push(`${filename}: Binding "${block.binding || 'DB'}" trỏ tới "${SHARED_D1_DATABASE_NAME}" bắt buộc phải đặt migrations_table = "${expectedTable}".`);
    } else if (actualTable !== expectedTable) {
      errors.push(`${filename}: Binding "${block.binding || 'DB'}" dùng migrations_table = "${actualTable}", phải là "${expectedTable}".`);
    }
  }

  return { ok: errors.length === 0, errors };
}

export function validateSharedD1Project({ prefix, migrationsDir, wranglerPath = null, requireShared = false }) {
  const prefixCheck = validatePrefix(prefix);
  if (!prefixCheck.ok) return { ok: false, errors: prefixCheck.errors, checkedFiles: [] };

  const errors = [];
  const checkedFiles = [];
  const dir = resolve(migrationsDir);
  if (!statSync(dir).isDirectory()) {
    return { ok: false, errors: [`Thư mục migrations không tồn tại: ${migrationsDir}`], checkedFiles };
  }

  const sqlFiles = readdirSync(dir)
    .filter(name => name.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b));

  for (const file of sqlFiles) {
    const fullPath = join(dir, file);
    checkedFiles.push(fullPath);
    const result = validateSharedD1Sql(readFileSync(fullPath, 'utf8'), prefix, file);
    errors.push(...result.errors);
  }

  if (wranglerPath) {
    const fullWrangler = resolve(wranglerPath);
    checkedFiles.push(fullWrangler);
    const result = validateWranglerSharedD1Config(
      readFileSync(fullWrangler, 'utf8'),
      prefix,
      wranglerPath,
      { requireShared },
    );
    errors.push(...result.errors);
  }

  return { ok: errors.length === 0, errors, checkedFiles };
}

function parseCliArgs(argv) {
  const opts = { prefix: '', migrations: '', wrangler: '', requireShared: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--prefix' && argv[i + 1]) opts.prefix = argv[++i];
    else if (arg === '--migrations' && argv[i + 1]) opts.migrations = argv[++i];
    else if (arg === '--wrangler' && argv[i + 1]) opts.wrangler = argv[++i];
    else if (arg === '--require-shared') opts.requireShared = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
  }
  return opts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help || !opts.prefix || !opts.migrations) {
    console.log('Usage: node scripts/check-shared-d1-migrations.mjs --prefix <prefix> --migrations <dir> [--wrangler <file>] [--require-shared]');
    process.exit(opts.help ? 0 : 1);
  }
  const result = validateSharedD1Project({
    prefix: opts.prefix,
    migrationsDir: opts.migrations,
    wranglerPath: opts.wrangler || null,
    requireShared: opts.requireShared,
  });
  if (!result.ok) {
    console.error(`[shared-d1] FAILED (${result.errors.length} error(s))`);
    for (const err of result.errors) console.error(`  - ${err}`);
    process.exit(1);
  }
  console.log(`[shared-d1] OK — prefix "${opts.prefix}_", checked ${result.checkedFiles.length} file(s).`);
}
