import fs from 'node:fs';
import path from 'node:path';
import {
  configPath,
  defaultConfig,
  detectTestCommand,
  saveConfig,
} from '../config.js';
import { ensureOr4ngeGitignore } from '../state.js';
import {
  getAgentsMarkerState,
  removeAgentsBlock,
  upsertAgentsBlock,
} from '../agents.js';

const defaultOut = (text) => process.stdout.write(text);
const defaultErr = (text) => process.stderr.write(text);
const CORRUPT_MARKERS_WARNING =
  'AGENTS.md contains incomplete or4nge markers; left AGENTS.md untouched';

function manageAgentsBlock(cwd, out, err) {
  const agentsPath = path.join(cwd, 'AGENTS.md');
  const existed = fs.existsSync(agentsPath);
  let content = '';

  if (existed) {
    try {
      content = fs.readFileSync(agentsPath, 'utf8');
    } catch (error) {
      err(`Unable to read ${agentsPath}: ${error.message}; left AGENTS.md untouched\n`);
      return;
    }
  }

  const markerState = getAgentsMarkerState(content);
  if (markerState.state === 'corrupt') {
    err(`${CORRUPT_MARKERS_WARNING}\n`);
    return;
  }

  const next = upsertAgentsBlock(content);
  if (!existed) {
    fs.writeFileSync(agentsPath, next, 'utf8');
    out(`Created AGENTS.md rules block: ${agentsPath}\n`);
  } else if (next !== content) {
    fs.writeFileSync(agentsPath, next, 'utf8');
    out(`Updated AGENTS.md rules block: ${agentsPath}\n`);
  } else {
    out(`AGENTS.md rules block already up to date: ${agentsPath}\n`);
  }
}

function removeAgentsBlockFromProject(cwd, out, err) {
  const agentsPath = path.join(cwd, 'AGENTS.md');
  if (!fs.existsSync(agentsPath)) {
    out(
      `No AGENTS.md found at ${agentsPath}; nothing to remove. Config and cache were not touched.\n`,
    );
    return 0;
  }

  const content = fs.readFileSync(agentsPath, 'utf8');
  const markerState = getAgentsMarkerState(content);

  if (markerState.state === 'corrupt') {
    err(`${CORRUPT_MARKERS_WARNING}\n`);
    out(`Nothing removed from ${agentsPath}. Config and cache were not touched.\n`);
    return 0;
  }

  if (markerState.state === 'none') {
    out(
      `No or4nge rules block found in ${agentsPath}; nothing removed. AGENTS.md left untouched. Config and cache were not touched.\n`,
    );
    return 0;
  }

  const updated = removeAgentsBlock(content);
  fs.writeFileSync(agentsPath, updated, 'utf8');
  out(`Removed the managed or4nge rules block from ${agentsPath}.\n`);
  out('Config (.or4nge.json) and cache (.or4nge/) were kept untouched.\n');
  return 0;
}

/**
 * Create .or4nge.json, .or4nge/.gitignore and the AGENTS.md rules block.
 * With remove=true only removes the marked block from an existing AGENTS.md.
 * @param {{
 *   cwd: string,
 *   force?: boolean,
 *   remove?: boolean,
 *   out?: (text: string) => void,
 *   err?: (text: string) => void
 * }} options
 * @returns {number} exit code
 */
export function initCommand({
  cwd,
  force = false,
  remove = false,
  out = defaultOut,
  err = defaultErr,
}) {
  if (remove) {
    return removeAgentsBlockFromProject(cwd, out, err);
  }

  const ignorePath = ensureOr4ngeGitignore(cwd);
  const file = configPath(cwd);
  const exists = fs.existsSync(file);

  if (exists && !force) {
    out(`Config already exists at ${file}; leaving it untouched (use --force to regenerate).\n`);
    out(
      `Local cache ignore ready: ${ignorePath} (ignores everything inside .or4nge/ without touching the project root .gitignore).\n`,
    );
  } else {
    const detected = detectTestCommand(cwd);
    const config = defaultConfig();
    config.test.command = detected.command;
    config.test.filterCommandTemplate = detected.filterCommandTemplate;
    saveConfig(cwd, config);

    const verb = exists ? 'Regenerated' : 'Created';
    out(`${verb} config: ${file}\n`);
    out(
      `Local cache ignore ready: ${ignorePath} (ignores everything inside .or4nge/ without touching the project root .gitignore).\n`,
    );

    if (detected.command) {
      out(`Detected test.command: ${detected.command}\n`);
    } else {
      out(
        `No test command detected; set test.command in ${path.basename(file)} or pass a command explicitly to 'or4nge run'.\n`,
      );
    }
  }

  manageAgentsBlock(cwd, out, err);
  return 0;
}
