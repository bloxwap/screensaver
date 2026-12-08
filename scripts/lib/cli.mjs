import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export function isMainModule(metaUrl, entry = process.argv[1]) {
  return Boolean(entry) && metaUrl === pathToFileURL(resolve(entry)).href;
}

export async function runMain(metaUrl, main, entry = process.argv[1]) {
  if (!isMainModule(metaUrl, entry)) return false;
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
  return true;
}
