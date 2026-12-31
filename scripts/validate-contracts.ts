#!/usr/bin/env bun
/** 校验 contracts 目录内所有契约与 hash 清单的 JSON 结构。 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dir, '..');
const contractsDir = join(root, 'contracts');
const errors: string[] = [];

function readJson(file: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      errors.push(`Invalid JSON root: ${file}`);
      return {};
    }
    return parsed as Record<string, unknown>;
  } catch (error) {
    errors.push(`Invalid JSON: ${file} (${error instanceof Error ? error.message : String(error)})`);
    return {};
  }
}

const toolContractFiles = readdirSync(contractsDir)
  .filter(
    (name) =>
      name.endsWith('.json') &&
      !name.includes('sha256') &&
      name !== 'release-matrix.json'
  )
  .sort();
for (const name of toolContractFiles) {
  const data = readJson(join(contractsDir, name));
  if (typeof data['server'] !== 'string' || !data['server']) {
    errors.push(`${name}: missing server`);
  }
  if (typeof data['version'] !== 'string' || !data['version']) {
    errors.push(`${name}: missing version`);
  }
  const tools = data['tools'];
  const domains = data['domains'];
  if (Array.isArray(tools)) {
    if (tools.length === 0 || !tools.every((item) => typeof item === 'string')) {
      errors.push(`${name}: tools must be a non-empty string array`);
    }
  } else if (domains && typeof domains === 'object') {
    for (const [domain, list] of Object.entries(domains as Record<string, unknown>)) {
      if (!Array.isArray(list) || !list.every((item) => typeof item === 'string')) {
        errors.push(`${name}: domains.${domain} must be a string array`);
      }
    }
  } else {
    errors.push(`${name}: missing tools or domains`);
  }
}

const hashFiles: Array<[string, string]> = [
  ['shared-files.sha256.json', 'files'],
  ['vendor-bundle.sha256.json', 'files'],
];
for (const [name, field] of hashFiles) {
  const file = join(contractsDir, name);
  if (!existsSync(file)) {
    errors.push(`Missing hash manifest: ${name}`);
    continue;
  }
  const data = readJson(file);
  const entries = data[field];
  if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
    errors.push(`${name}: missing ${field} map`);
    continue;
  }
  for (const [key, value] of Object.entries(entries as Record<string, unknown>)) {
    if (typeof value !== 'string' || !/^[a-f0-9]{64}$/u.test(value)) {
      errors.push(`${name}: invalid sha256 for ${key}`);
    }
  }
}

const releaseMatrixPath = join(contractsDir, 'release-matrix.json');
if (existsSync(releaseMatrixPath)) {
  const matrix = readJson(releaseMatrixPath);
  const repos = matrix['repos'];
  if (!repos || typeof repos !== 'object' || Array.isArray(repos)) {
    errors.push('release-matrix.json: missing repos map');
  } else {
    for (const [repo, value] of Object.entries(repos as Record<string, unknown>)) {
      const packages = (value as { packages?: unknown })?.packages;
      if (!Array.isArray(packages) || packages.length === 0) {
        errors.push(`release-matrix.json: ${repo} has no packages`);
        continue;
      }
      for (const pkg of packages) {
        const entry = pkg as Record<string, unknown>;
        if (typeof entry['name'] !== 'string' || typeof entry['path'] !== 'string' || typeof entry['version'] !== 'string') {
          errors.push(`release-matrix.json: ${repo} package entry invalid`);
        }
      }
    }
  }
}

if (errors.length > 0) {
  for (const error of errors) process.stderr.write(`❌ ${error}\n`);
  process.exit(1);
}
process.stdout.write(
  `✅ contracts valid (${toolContractFiles.length} tool contracts + ${hashFiles.length} hash manifests)\n`
);
