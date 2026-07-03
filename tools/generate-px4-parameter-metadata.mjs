#!/usr/bin/env node

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

const DEFAULT_CONFIG = 'tools/px4-parameter-metadata.sources.json';

async function main() {
  const root = process.cwd();
  const configPath = path.resolve(root, readArg('--config') ?? DEFAULT_CONFIG);
  const config = await readJson(configPath);
  const outputPath = path.resolve(root, config.output);
  const packs = [];

  for (const source of config.packs ?? []) {
    validateSource(source);
    const sourcePath = path.resolve(root, source.path);
    const raw = await readJson(sourcePath);
    packs.push(buildPack(source, raw));
  }

  packs.sort((a, b) => a.id.localeCompare(b.id));
  await mkdir(path.dirname(outputPath), { recursive: true });
  await writeFile(outputPath, renderTypeScript(packs), 'utf8');

  console.log(`Generated ${packs.length} PX4 metadata packs -> ${relative(root, outputPath)}`);
}

function readArg(name) {
  const index = process.argv.indexOf(name);
  if (index < 0) return null;
  return process.argv[index + 1] ?? null;
}

async function readJson(filePath) {
  try {
    return JSON.parse(await readFile(filePath, 'utf8'));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to read JSON ${filePath}: ${message}`);
  }
}

function validateSource(source) {
  for (const key of ['id', 'label', 'version', 'path']) {
    if (!source?.[key] || typeof source[key] !== 'string') {
      throw new Error(`Invalid PX4 metadata source: missing ${key}`);
    }
  }
}

function buildPack(source, raw) {
  if (!Array.isArray(raw.parameters)) {
    throw new Error(`${source.path} is not a PX4 parameters.json file`);
  }

  const params = {};
  for (const rawParam of raw.parameters) {
    const normalized = normalizeParam(rawParam);
    if (normalized) {
      params[normalized.name] = normalized;
    }
  }

  return {
    id: source.id,
    label: source.label,
    version: source.version,
    source: source.path,
    params: sortObject(params),
  };
}

function normalizeParam(raw) {
  const name = stringOrNull(raw.name);
  if (!name) return null;

  const metadata = {
    name,
    group: stringOrNull(raw.group) ?? 'Uncategorized',
    summary: stringOrNull(raw.shortDesc) ?? name,
  };

  assignString(metadata, 'type', raw.type);
  assignString(metadata, 'category', raw.category);
  assignString(metadata, 'description', raw.longDesc);
  assignString(metadata, 'unit', raw.units);
  assignNumber(metadata, 'min', raw.min);
  assignNumber(metadata, 'max', raw.max);
  assignNumber(metadata, 'increment', raw.increment);
  assignNumber(metadata, 'decimalPlaces', raw.decimalPlaces);
  assignBoolean(metadata, 'readOnly', raw.readOnly);
  assignBoolean(metadata, 'volatile', raw.volatile);
  assignBoolean(metadata, 'rebootRequired', raw.rebootRequired);

  if (raw.default !== undefined && raw.default !== null && raw.default !== '') {
    metadata.defaultValue = normalizeRawValue(raw.default);
  }

  const values = normalizeValues(raw.values);
  if (values.length > 0) {
    metadata.values = values;
  }

  const bitmask = normalizeBitmask(raw.bitmask);
  if (bitmask.length > 0) {
    metadata.bitmask = bitmask;
  }

  return metadata;
}

function normalizeValues(values) {
  if (!Array.isArray(values)) return [];
  return values
    .map((entry) => {
      const value = numberOrNull(entry?.value);
      const label = stringOrNull(entry?.description);
      if (value == null || !label) return null;
      return { value, label };
    })
    .filter(Boolean)
    .sort((a, b) => a.value - b.value);
}

function normalizeBitmask(bitmask) {
  if (!Array.isArray(bitmask)) return [];
  return bitmask
    .map((entry) => {
      const index = numberOrNull(entry?.index);
      const label = stringOrNull(entry?.description);
      if (index == null || !label) return null;
      return { index, label };
    })
    .filter(Boolean)
    .sort((a, b) => a.index - b.index);
}

function assignString(target, key, value) {
  const normalized = stringOrNull(value);
  if (normalized) target[key] = normalized;
}

function assignNumber(target, key, value) {
  const normalized = numberOrNull(value);
  if (normalized != null) target[key] = normalized;
}

function assignBoolean(target, key, value) {
  if (typeof value === 'boolean') target[key] = value;
}

function stringOrNull(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function numberOrNull(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function normalizeRawValue(value) {
  if (typeof value === 'boolean') return value;
  const numeric = numberOrNull(value);
  if (numeric != null) return numeric;
  return String(value);
}

function sortObject(object) {
  return Object.fromEntries(Object.entries(object).sort(([a], [b]) => a.localeCompare(b)));
}

function renderTypeScript(packs) {
  return `import type { Px4ParameterMetadataPack } from './px4ParameterMetadataTypes';

// Generated by tools/generate-px4-parameter-metadata.mjs.
// Source files are listed in tools/px4-parameter-metadata.sources.json.
// Do not edit by hand.
export const GENERATED_PX4_PARAMETER_METADATA_PACKS: Px4ParameterMetadataPack[] = ${JSON.stringify(
    packs,
    null,
    2,
  )};
`;
}

function relative(root, target) {
  return path.relative(root, target).split(path.sep).join('/');
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
