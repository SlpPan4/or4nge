import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_TOKEN_BUDGET = Object.freeze({
  runSummaryChars: 4000,
  readMaxLines: 400,
  mapBudgetTokens: 1500,
  packBudgetTokens: 12000,
  packMaxFiles: 10,
});

export const DEFAULT_SCAN = Object.freeze({
  ignoreDirs: Object.freeze([
    'node_modules',
    '.git',
    'bin',
    'obj',
    'dist',
    'build',
    '.next',
    '.nuxt',
    '.or4nge',
    'coverage',
    '.venv',
    'venv',
    '__pycache__',
  ]),
  sourceExtensions: Object.freeze([
    '.cs',
    '.js',
    '.jsx',
    '.ts',
    '.tsx',
    '.mjs',
    '.cjs',
    '.vue',
    '.py',
  ]),
  testPathPatterns: Object.freeze([
    'test',
    'tests',
    'integrationtests',
    '__tests__',
    'e2e',
  ]),
  excludePathParts: Object.freeze([
    'design/',
    'zip_extracted/',
    'storybook-static/',
    '.storybook-static/',
  ]),
  excludePaths: Object.freeze([]),
});

export const DEFAULT_CONFIG = Object.freeze({
  version: 1,
  tokenBudget: DEFAULT_TOKEN_BUDGET,
  test: Object.freeze({
    command: null,
    filterCommandTemplate: null,
  }),
  scan: DEFAULT_SCAN,
});

export function defaultConfig() {
  return {
    version: 1,
    tokenBudget: { ...DEFAULT_TOKEN_BUDGET },
    test: { command: null, filterCommandTemplate: null },
    scan: {
      ignoreDirs: [...DEFAULT_SCAN.ignoreDirs],
      sourceExtensions: [...DEFAULT_SCAN.sourceExtensions],
      testPathPatterns: [...DEFAULT_SCAN.testPathPatterns],
      excludePathParts: [...DEFAULT_SCAN.excludePathParts],
      excludePaths: [...DEFAULT_SCAN.excludePaths],
    },
  };
}

function positiveIntOr(value, fallback) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 1) {
    return Math.floor(value);
  }
  return fallback;
}

function stringOrNull(value) {
  if (typeof value === 'string' && value.trim().length > 0) return value;
  return null;
}

function stringArrayOr(value, fallback) {
  if (!Array.isArray(value)) return [...fallback];
  return value.filter((item) => typeof item === 'string' && item.length > 0);
}

export function normalizeConfig(raw) {
  const config = defaultConfig();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return config;

  if (typeof raw.version === 'number' && Number.isFinite(raw.version)) {
    config.version = raw.version;
  }

  const budget = raw.tokenBudget;
  if (budget && typeof budget === 'object' && !Array.isArray(budget)) {
    config.tokenBudget.runSummaryChars = positiveIntOr(
      budget.runSummaryChars,
      DEFAULT_TOKEN_BUDGET.runSummaryChars,
    );
    config.tokenBudget.readMaxLines = positiveIntOr(
      budget.readMaxLines,
      DEFAULT_TOKEN_BUDGET.readMaxLines,
    );
    config.tokenBudget.mapBudgetTokens = positiveIntOr(
      budget.mapBudgetTokens,
      DEFAULT_TOKEN_BUDGET.mapBudgetTokens,
    );
    config.tokenBudget.packBudgetTokens = positiveIntOr(
      budget.packBudgetTokens,
      DEFAULT_TOKEN_BUDGET.packBudgetTokens,
    );
    config.tokenBudget.packMaxFiles = positiveIntOr(
      budget.packMaxFiles,
      DEFAULT_TOKEN_BUDGET.packMaxFiles,
    );
  }

  const test = raw.test;
  if (test && typeof test === 'object' && !Array.isArray(test)) {
    config.test.command = stringOrNull(test.command);
    config.test.filterCommandTemplate = stringOrNull(test.filterCommandTemplate);
  }

  const scan = raw.scan;
  if (scan && typeof scan === 'object' && !Array.isArray(scan)) {
    config.scan.ignoreDirs = stringArrayOr(scan.ignoreDirs, DEFAULT_SCAN.ignoreDirs);
    config.scan.sourceExtensions = stringArrayOr(
      scan.sourceExtensions,
      DEFAULT_SCAN.sourceExtensions,
    );
    config.scan.testPathPatterns = stringArrayOr(
      scan.testPathPatterns,
      DEFAULT_SCAN.testPathPatterns,
    );
    config.scan.excludePathParts = stringArrayOr(
      scan.excludePathParts,
      DEFAULT_SCAN.excludePathParts,
    );
    config.scan.excludePaths = stringArrayOr(
      scan.excludePaths,
      DEFAULT_SCAN.excludePaths,
    );
  }

  return config;
}

export function configPath(cwd) {
  return path.join(cwd, '.or4nge.json');
}

/**
 * Load <cwd>/.or4nge.json. Missing files or invalid JSON return defaults.
 * @param {string} cwd
 */
export function loadConfig(cwd) {
  const file = configPath(cwd);
  let parsed;
  try {
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    parsed = JSON.parse(text);
  } catch {
    return defaultConfig();
  }
  return normalizeConfig(parsed);
}

export function saveConfig(cwd, config) {
  const file = configPath(cwd);
  const body = `${JSON.stringify(normalizeConfig(config), null, 2)}\n`;
  fs.writeFileSync(file, body, 'utf8');
  return file;
}

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'bin',
  'obj',
  '.next',
  'dist',
  '.venv',
  'venv',
]);

const MAX_SCAN_DEPTH = 3;

function toPosixPath(relativePath) {
  return relativePath.split(path.sep).join('/');
}

function pathDepth(relPath) {
  return relPath.split('/').length;
}

function compareCandidates(a, b) {
  const depthDiff = pathDepth(a) - pathDepth(b);
  if (depthDiff !== 0) return depthDiff;
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function findDotnetProjects(cwd) {
  const sln = [];
  const csproj = [];

  function walk(absDir, relDir, depth) {
    let entries;
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(absDir, entry.name);
      const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;

      if (entry.isDirectory()) {
        if (entry.isSymbolicLink()) continue;
        if (IGNORED_DIRS.has(entry.name)) continue;
        if (depth < MAX_SCAN_DEPTH) {
          walk(fullPath, relPath, depth + 1);
        }
        continue;
      }

      if (!entry.isFile()) continue;
      if (entry.name.toLowerCase().endsWith('.sln')) {
        sln.push(relPath);
      } else if (entry.name.toLowerCase().endsWith('.csproj')) {
        csproj.push(relPath);
      }
    }
  }

  walk(cwd, '', 0);

  if (sln.length > 0) {
    sln.sort(compareCandidates);
    return sln[0];
  }
  if (csproj.length > 0) {
    csproj.sort(compareCandidates);
    return csproj[0];
  }
  return null;
}

function detectNodeTest(cwd) {
  const pkgPath = path.join(cwd, 'package.json');
  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  } catch {
    return false;
  }
  const script = pkg && pkg.scripts && pkg.scripts.test;
  if (typeof script !== 'string') return false;
  const trimmed = script.trim();
  if (trimmed.length === 0) return false;
  if (/no test specified/i.test(trimmed)) return false;
  return true;
}

function detectPythonTest(cwd) {
  const markers = ['pyproject.toml', 'pytest.ini', 'requirements.txt'];
  return markers.some((name) => fs.existsSync(path.join(cwd, name)));
}

/**
 * Detect a default test command without running anything.
 * @param {string} cwd
 * @returns {{ command: string | null, filterCommandTemplate: string | null }}
 */
export function detectTestCommand(cwd) {
  const dotnetProject = findDotnetProjects(cwd);
  if (dotnetProject) {
    const project = toPosixPath(dotnetProject);
    return {
      command: `dotnet test ${project} -c Release`,
      filterCommandTemplate: `dotnet test ${project} -c Release --filter "{filter}"`,
    };
  }

  if (detectNodeTest(cwd)) {
    return {
      command: 'npm test',
      filterCommandTemplate: 'npm test -- {filter}',
    };
  }

  if (detectPythonTest(cwd)) {
    return {
      command: 'python -m pytest',
      filterCommandTemplate: 'python -m pytest -k {filter}',
    };
  }

  return { command: null, filterCommandTemplate: null };
}
