import { spawn } from 'node:child_process';

/** Opens a URL in the default browser. Returns false when no opener could start. */
export function openInBrowser(url: string): Promise<boolean> {
  const [command, args] = opener(url);

  return new Promise((resolve) => {
    try {
      const child = spawn(command, args, { stdio: 'ignore', detached: true });

      child.once('error', () => resolve(false));
      child.once('spawn', () => {
        child.unref();
        resolve(true);
      });
    } catch {
      resolve(false);
    }
  });
}

function opener(url: string): [string, string[]] {
  switch (process.platform) {
    case 'darwin':
      return ['open', [url]];
    case 'win32':
      return ['cmd', ['/c', 'start', '""', url.replace(/&/g, '^&')]];
    default:
      return ['xdg-open', [url]];
  }
}
