#!/usr/bin/env bun
/**
 * 跨仓库契约与 vendor 完整性门禁。
 *
 * 用法（在消费仓库根目录）：bun <contracts>/scripts/verify-contracts.ts --kind office|media|mcp-http
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const SCRIPT_DIR = dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/u, '$1'));
const CONTRACTS_DIR = resolve(SCRIPT_DIR, '../contracts');
const ROOT = process.cwd();
const kindArg = process.argv.indexOf('--kind');
const kind = kindArg >= 0 ? process.argv[kindArg + 1] : '';
if (!kind) {
  process.stderr.write('Missing --kind office|media|mcp-http\n');
  process.exit(2);
}

const errors: string[] = [];
const normalize = (value: string) => value.replace(/\\/gu, '/');

function readJson(path: string): Record<string, unknown> {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  } catch {
    errors.push(`Invalid JSON: ${path}`);
    return {};
  }
}

function walkTs(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      files.push(...walkTs(full));
    } else if (entry.name.endsWith('.ts')) {
      files.push(full);
    }
  }
  return files;
}

// 1. 禁止 app 层耦合
const sourceDirs = [
  ...(existsSync(join(ROOT, 'src')) ? [join(ROOT, 'src')] : []),
  ...(existsSync(join(ROOT, 'packages'))
    ? readdirSync(join(ROOT, 'packages'), { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => join(ROOT, 'packages', e.name, 'src'))
    : []),
];
for (const dir of sourceDirs) {
  for (const file of walkTs(dir)) {
    const content = readFileSync(file, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//gu, '')
      .replace(/\/\/.*$/gmu, '');
    if (/from\s+['"]@modules\//u.test(content) || /import\(\s*['"]@modules\//u.test(content)) {
      errors.push(`Forbidden app-layer import in ${normalize(file)}`);
    }
  }
}

// 2. vendor manifest 完整性
const vendorDir = join(ROOT, 'vendor');
const manifestPath = join(vendorDir, 'manifest.json');
if (existsSync(manifestPath)) {
  const manifest = readJson(manifestPath) as {
    packages?: Record<string, { file?: string; sha256?: string }>;
  };
  const listed = new Set<string>();
  for (const [name, entry] of Object.entries(manifest.packages ?? {})) {
    if (!entry.file || !entry.sha256) {
      errors.push(`Vendor manifest entry invalid: ${name}`);
      continue;
    }
    listed.add(entry.file);
    const file = join(vendorDir, entry.file);
    if (!existsSync(file)) {
      errors.push(`Missing vendored tarball: ${entry.file}`);
      continue;
    }
    const actual = createHash('sha256').update(readFileSync(file)).digest('hex');
    if (actual !== entry.sha256) {
      errors.push(`Vendor hash mismatch: ${name} (${entry.file})`);
    }
  }
  for (const file of readdirSync(vendorDir)) {
    if (file.endsWith('.tgz') && !listed.has(file)) {
      errors.push(`Unlisted vendored tarball: ${file}`);
    }
  }
  const canonicalPath = join(CONTRACTS_DIR, 'vendor-bundle.sha256.json');
  if (existsSync(canonicalPath)) {
    const canonical = readJson(canonicalPath) as {
      files?: Record<string, string>;
    };
    for (const [name, entry] of Object.entries(manifest.packages ?? {})) {
      const actual = entry.file ? canonical.files?.[entry.file] : undefined;
      if (actual && entry.sha256 && actual !== entry.sha256) {
        errors.push(
          `Vendor tarball drift vs Liri bundle: ${name} (${entry.file})`
        );
      }
    }
  }
}

// 2b. shared-* 副本 hash 漂移（与主仓 shared/ 的契约快照比对）
const sharedManifestPath = join(CONTRACTS_DIR, 'shared-files.sha256.json');
if (existsSync(sharedManifestPath)) {
  const sharedManifest = readJson(sharedManifestPath) as {
    files?: Record<string, string>;
  };
  const sharedFiles = sharedManifest.files ?? {};
  const kinds = [...new Set(Object.keys(sharedFiles).map((key) => key.split('/')[0]))];
  for (const kind of kinds) {
    const srcDir = join(ROOT, 'packages', `shared-${kind}`, 'src');
    if (!existsSync(srcDir)) continue;
    for (const [key, expected] of Object.entries(sharedFiles)) {
      if (!key.startsWith(`${kind}/`)) continue;
      const rel = key.slice(kind.length + 1);
      const file = join(srcDir, rel);
      if (!existsSync(file)) {
        errors.push(`Missing shared file: packages/shared-${kind}/src/${rel}`);
        continue;
      }
      const actual = createHash('sha256')
        .update(readFileSync(file))
        .digest('hex');
      if (actual !== expected) {
        errors.push(
          `Shared hash mismatch: packages/shared-${kind}/src/${rel}`
        );
      }
    }
  }
}

// 3. 工具契约
if (kind === 'office') {
  const office = readJson(join(CONTRACTS_DIR, 'office-mcp.json')) as { tools?: string[] };
  const mod = (await import(
    pathToFileURL(join(ROOT, 'packages/office-mcp/src/tools.ts')).href
  )) as { OFFICE_MCP_TOOL_NAMES?: readonly string[] };
  const actual = [...(mod.OFFICE_MCP_TOOL_NAMES ?? [])];
  if (JSON.stringify(actual) !== JSON.stringify(office.tools ?? [])) {
    errors.push(`office-mcp tools contract mismatch: ${JSON.stringify(actual)}`);
  }
  const mail = readJson(join(CONTRACTS_DIR, 'mail-calendar-mcp.json')) as { tools?: string[] };
  const mailMod = (await import(
    pathToFileURL(join(ROOT, 'packages/mail-calendar-mcp/src/tools.ts')).href
  )) as { MAIL_CALENDAR_MCP_TOOL_NAMES?: readonly string[] };
  const mailActual = [...(mailMod.MAIL_CALENDAR_MCP_TOOL_NAMES ?? [])];
  if (JSON.stringify(mailActual) !== JSON.stringify(mail.tools ?? [])) {
    errors.push(`mail-calendar-mcp tools contract mismatch: ${JSON.stringify(mailActual)}`);
  }
} else if (kind === 'media') {
  const media = readJson(join(CONTRACTS_DIR, 'media-mcp.json')) as {
    domains?: Record<string, string[]>;
  };
  const mod = (await import(
    pathToFileURL(join(ROOT, 'packages/media-mcp/src/tools.ts')).href
  )) as { getMediaMcpToolDefinitions?: (domain: string) => Array<{ name: string }> };
  for (const domain of ['image', 'video', 'audio']) {
    const actual = (mod.getMediaMcpToolDefinitions?.(domain) ?? []).map((t) => t.name);
    if (JSON.stringify(actual) !== JSON.stringify(media.domains?.[domain] ?? [])) {
      errors.push(`media-mcp ${domain} tools contract mismatch: ${JSON.stringify(actual)}`);
    }
  }
} else if (kind === 'browser') {
  const browser = readJson(join(CONTRACTS_DIR, 'browser-mcp.json')) as { tools?: string[] };
  const mod = (await import(
    pathToFileURL(join(ROOT, 'packages/browser-mcp/src/server.ts')).href
  )) as { BROWSER_MCP_TOOL_NAMES?: readonly string[] };
  const actual = [...(mod.BROWSER_MCP_TOOL_NAMES ?? [])];
  if (JSON.stringify(actual) !== JSON.stringify(browser.tools ?? [])) {
    errors.push(`browser-mcp tools contract mismatch: ${JSON.stringify(actual)}`);
  }
} else if (kind === 'notebook') {
  const notebook = readJson(join(CONTRACTS_DIR, 'notebook-mcp.json')) as { tools?: string[] };
  const mod = (await import(
    pathToFileURL(join(ROOT, 'packages/notebook-mcp/src/server.ts')).href
  )) as { NOTEBOOK_MCP_TOOL_NAMES?: readonly string[] };
  const actual = [...(mod.NOTEBOOK_MCP_TOOL_NAMES ?? [])];
  if (JSON.stringify(actual) !== JSON.stringify(notebook.tools ?? [])) {
    errors.push(`notebook-mcp tools contract mismatch: ${JSON.stringify(actual)}`);
  }
} else if (kind === 'evals') {
  const evals = readJson(join(CONTRACTS_DIR, 'evals-mcp.json')) as { tools?: string[] };
  const mod = (await import(
    pathToFileURL(join(ROOT, 'packages/evals-mcp/src/server.ts')).href
  )) as { EVALS_MCP_TOOL_NAMES?: readonly string[] };
  const actual = [...(mod.EVALS_MCP_TOOL_NAMES ?? [])];
  if (JSON.stringify(actual) !== JSON.stringify(evals.tools ?? [])) {
    errors.push(`evals-mcp tools contract mismatch: ${JSON.stringify(actual)}`);
  }
} else if (kind === 'mcp-http') {
  const index = join(ROOT, 'src/index.ts');
  const content = existsSync(index) ? readFileSync(index, 'utf8') : '';
  for (const token of ['startMcpHttpServer', 'MCP_HTTP_AUTH_TOKEN', '/healthz']) {
    if (!content.includes(token)) errors.push(`mcp-http missing contract token: ${token}`);
  }
} else {
  errors.push(`Unknown kind: ${kind}`);
}

if (errors.length > 0) {
  process.stderr.write(`❌ ${errors.length} contract gate failure(s):\n`);
  for (const error of errors) process.stderr.write(`  - ${error}\n`);
  process.exit(1);
}
process.stdout.write(`✅ contracts gate passed (${kind})\n`);

