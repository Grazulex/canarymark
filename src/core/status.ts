import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { detectProfile } from '../profiles/index.js';
import { CliError } from '../utils/errors.js';
import type { ApiClient, EnvironmentType, Presence } from './api-client.js';
import { definedNames } from './env-file.js';
import { getInstall } from './state.js';

export type StatusReport = {
	presence: Presence;
	verifiedAt: string | null;
	lastEventAt: string | null;
	/** `not_local`: the block was printed, there is no local file to check. */
	block: 'present' | 'missing' | 'not_local';
	/** Names (never values) of lure variables no longer defined in the file. */
	missingVariables: string[];
	lures: { id: string; type: string; state: string; variables: string[] }[];
};

/** Reads the install state, asks the API and checks the local block. Prints nothing. */
export async function buildStatus(
	opts: { environment: EnvironmentType },
	deps: { api: Pick<ApiClient, 'status'>; cwd: string }
): Promise<StatusReport> {
	const project = realpathSync(deps.cwd);
	const state = getInstall(project, opts.environment);
	if (!state) {
		throw new CliError(
			`No CanaryMark install found for ${opts.environment} in ${project}. Run \`canarymark init\` first.`
		);
	}

	let block: StatusReport['block'] = 'not_local';
	const missingVariables: string[] = [];
	const names = new Map(state.lures.map((l) => [l.id, Object.values(l.variables)]));
	if (state.written) {
		const envPath = join(project, detectProfile(project).targets.env);
		const content = existsSync(envPath) ? readFileSync(envPath, 'utf8') : '';
		const lines = content.split(/\r?\n/);
		block = lines.includes(state.header) ? 'present' : 'missing';
		if (block === 'present') {
			const defined = definedNames(content);
			for (const name of [...names.values()].flat()) {
				if (!defined.has(name)) {
					missingVariables.push(name);
				}
			}
		}
	}

	const remote = await deps.api.status(state.appId, opts.environment);
	return {
		presence: remote.presence,
		verifiedAt: remote.verified_at,
		lastEventAt: remote.last_event_at,
		block,
		missingVariables,
		// Names come from the local state: nothing the API returns is echoed as a variable.
		lures: remote.lures.map((l) => ({
			id: l.id,
			type: l.type,
			state: l.state,
			variables: names.get(l.id) ?? [],
		})),
	};
}
