import { execFileSync } from 'node:child_process';
import { basename, dirname } from 'node:path';

/** True when Git tracks the file. False when Git is missing or the folder is not a repository. */
export function isTrackedByGit(path: string): boolean {
	try {
		execFileSync('git', ['ls-files', '--error-unmatch', '--', basename(path)], {
			cwd: dirname(path),
			stdio: 'ignore',
		});
		return true;
	} catch {
		return false;
	}
}
