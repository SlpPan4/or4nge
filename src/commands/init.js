import fs from 'node:fs';
import path from 'node:path';
import {
  configPath,
  defaultConfig,
  detectTestCommand,
  saveConfig,
} from '../config.js';
import { ensureOr4ngeGitignore } from '../state.js';

const defaultOut = (text) => process.stdout.write(text);

/**
 * Create .or4nge.json and .or4nge/.gitignore in the project directory.
 * @param {{ cwd: string, force?: boolean, out?: (text: string) => void }} options
 * @returns {number} exit code
 */
export function initCommand({ cwd, force = false, out = defaultOut }) {
  const ignorePath = ensureOr4ngeGitignore(cwd);
  const file = configPath(cwd);
  const exists = fs.existsSync(file);

  if (exists && !force) {
    out(`Config already exists at ${file}; leaving it untouched (use --force to regenerate).\n`);
    out(
      `Local cache ignore ready: ${ignorePath} (ignores everything inside .or4nge/ without touching the project root .gitignore).\n`,
    );
    return 0;
  }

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

  return 0;
}
