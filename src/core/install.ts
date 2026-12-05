import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { detectProfile } from '../profiles/index.js';
import { CliError } from '../utils/errors.js';
import type {
	ApiClient,
	EnvironmentType,
	LureBatch,
	LureType,
	VariableNames,
} from './api-client.js';
import { appendBlock, appendEmptyKeys, definedNames, pickName, writeAtomic } from './env-file.js';
import { isTrackedByGit } from './git.js';
import { type InstallState, fingerprint, getInstall, saveInstall } from './state.js';

export const LURE_TYPES: readonly LureType[] = ['dns', 'http_key'];
export const ENVIRONMENTS: readonly EnvironmentType[] = ['local', 'ci', 'staging', 'production'];
export const FORMATS = ['dotenv', 'json', 'yaml'] as const;

export type InstallOptions = {
	app: string;
	environment: EnvironmentType;
	types: LureType[];
	print: boolean;
	format: (typeof FORMATS)[number];
	productionHost: 'forge' | 'containers' | 'other';
};

export type InstallResult = {
	status: 'written' | 'printed';
	printed?: string;
	warnings: string[];
};

export type InstallDeps = {
	api: Pick<ApiClient, 'ensureApp' | 'createLures' | 'confirmLures'>;
	cwd: string;
	now?: () => Date;
};

/** Same rule as the API's confirm route. */
const VARIABLE_NAME = /^[A-Z][A-Z0-9_]*$/;

type Chosen = { name: string; value: string };

function validateTypes(types: string[]): LureType[] {
	if (types.length === 0) {
		throw new CliError(`Choose at least one lure type: ${LURE_TYPES.join(', ')}.`);
	}
	for (const type of types) {
		if (!(LURE_TYPES as readonly string[]).includes(type)) {
			throw new CliError(`Unknown lure type "${type}". Available: ${LURE_TYPES.join(', ')}.`);
		}
	}
	return [...new Set(types)] as LureType[];
}

function hasLine(content: string, line: string): boolean {
	return content.split('\n').some((l) => l.replace(/\r$/, '') === line);
}

function assertSingleLine(label: string, value: string): void {
	if (/[\r\n]/.test(value)) {
		throw new CliError(
			`The CanaryMark API returned a ${label} with a line break. Nothing was written.`
		);
	}
}

/** Picks a free name for every variable and checks everything that will reach a file. */
function chooseNames(
	batch: LureBatch,
	taken: Set<string>
): { names: VariableNames; entries: Chosen[] } {
	assertSingleLine('block header', batch.block.header);
	assertSingleLine('block footer', batch.block.footer);

	const used = new Set(taken);
	const names: VariableNames = {};
	const entries: Chosen[] = [];
	for (const lure of batch.lures) {
		names[lure.id] = {};
		for (const variable of lure.variables) {
			const name = pickName(variable.candidates, used);
			if (name === null) {
				throw new CliError(
					`Every name proposed for a variable is already used in your .env or .env.example (${variable.candidates.join(', ')}). Nothing was written.`
				);
			}
			assertSingleLine('variable name', name);
			if (!VARIABLE_NAME.test(name)) {
				throw new CliError(
					`The CanaryMark API returned an invalid variable name "${name}". Nothing was written.`
				);
			}
			assertSingleLine('variable value', variable.value);
			used.add(name);
			(names[lure.id] as Record<string, string>)[variable.role] = name;
			entries.push({ name, value: variable.value });
		}
	}
	return { names, entries };
}

function render(batch: LureBatch, entries: Chosen[], format: InstallOptions['format']): string {
	const { header, footer } = batch.block;
	if (format === 'json') {
		return `${JSON.stringify(Object.fromEntries(entries.map((e) => [e.name, e.value])), null, 2)}\n`;
	}
	if (format === 'yaml') {
		const comment = (line: string) => (line.startsWith('#') ? [line] : []);
		const lines = entries.map((e) => `${JSON.stringify(e.name)}: ${JSON.stringify(e.value)}`);
		return `${[...comment(header), ...lines, ...comment(footer)].join('\n')}\n`;
	}
	return appendBlock('', { header, footer, entries: entries.map((e) => [e.name, e.value]) });
}

/** Restores a file to its previous content. Returns false when that failed. */
function restore(path: string, content: string | null): boolean {
	if (content === null) {
		return true;
	}
	try {
		writeAtomic(path, content);
		return true;
	} catch {
		return false;
	}
}

/**
 * Asks the API for a batch of lures, then writes it into the local .env (environment `local`
 * without `--print`) or returns it for printing. No prompt and no console output here.
 */
export async function install(opts: InstallOptions, deps: InstallDeps): Promise<InstallResult> {
	const types = validateTypes(opts.types as string[]);
	if (!(ENVIRONMENTS as readonly string[]).includes(opts.environment)) {
		throw new CliError(`Unknown environment "${opts.environment}".`);
	}
	if (!(FORMATS as readonly string[]).includes(opts.format)) {
		throw new CliError(`Unknown format "${opts.format}". Available: ${FORMATS.join(', ')}.`);
	}
	const app = opts.app.trim();
	if (app === '') {
		throw new CliError('The app name is empty.');
	}

	const project = realpathSync(deps.cwd);
	const profile = detectProfile(project);
	const envPath = join(project, profile.targets.env);
	const examplePath = join(project, profile.targets.example);
	const write = opts.environment === 'local' && !opts.print;
	const warnings: string[] = [];
	// Read first: a corrupt state.json must fail before any lure is created.
	// Any previous install of this project and environment, written or printed, still has live
	// lures on the API: overwriting its state would leave them unrevokable from here.
	if (getInstall(project, opts.environment) !== null) {
		throw new CliError(
			`CanaryMark is already installed for ${opts.environment} in ${project}. Run \`canarymark uninstall --env ${opts.environment}\` first.`
		);
	}

	let original: string | null = null;
	if (write) {
		if (!existsSync(envPath)) {
			throw new CliError(
				`No ${profile.targets.env} in ${project}. Create it first, or run \`canarymark init --print\` to get the block.`
			);
		}
		if (isTrackedByGit(envPath)) {
			throw new CliError(
				`${profile.targets.env} is tracked by Git: the lures would end up in your repository. Untrack it (git rm --cached ${profile.targets.env}) and run init again.`
			);
		}
		original = readFileSync(envPath, 'utf8');
	}
	if (profile.configCachePath && existsSync(join(project, profile.configCachePath))) {
		warnings.push(
			`The configuration is cached (${profile.configCachePath}). Run \`php artisan config:cache\` again so the app sees the new variables.`
		);
	}

	const created = await deps.api.ensureApp(app);
	const batch = await deps.api.createLures(created.id, {
		environment: opts.environment,
		profile: profile.name,
		types,
	});

	// A name already in .env.example is taken too: uninstall would otherwise remove its empty key.
	const taken = new Set<string>();
	if (original !== null) {
		for (const name of definedNames(original)) {
			taken.add(name);
		}
		if (existsSync(examplePath)) {
			for (const name of definedNames(readFileSync(examplePath, 'utf8'))) {
				taken.add(name);
			}
		}
	}
	const { names, entries } = chooseNames(batch, taken);

	let printed: string | undefined;
	let exampleOriginal: string | null = null;
	if (original !== null) {
		if (hasLine(original, batch.block.header)) {
			throw new CliError(
				`${profile.targets.env} already contains the line "${batch.block.header}". Run \`canarymark uninstall\` first.`
			);
		}
		const block = {
			...batch.block,
			entries: entries.map((e): [string, string] => [e.name, e.value]),
		};
		exampleOriginal = existsSync(examplePath) ? readFileSync(examplePath, 'utf8') : null;
		writeAtomic(envPath, appendBlock(original, block));
		try {
			if (exampleOriginal !== null) {
				const present = definedNames(exampleOriginal);
				const missing = entries.map((e) => e.name).filter((n) => !present.has(n));
				writeAtomic(examplePath, appendEmptyKeys(exampleOriginal, missing));
			}
			await deps.api.confirmLures(created.id, batch.batch_id, names);
		} catch (error) {
			const exampleRestored = restore(examplePath, exampleOriginal);
			const envRestored = restore(envPath, original);
			if (!envRestored || !exampleRestored) {
				const reason = error instanceof Error ? error.message : String(error);
				const steps: string[] = [];
				if (!envRestored) {
					steps.push(
						`in ${profile.targets.env}, delete by hand the lines from "${batch.block.header}" to "${batch.block.footer}"`
					);
				}
				if (!exampleRestored) {
					steps.push(
						`in ${profile.targets.example}, delete by hand the empty ${entries.map((e) => e.name).join(', ')}`
					);
				}
				throw new CliError(
					`${reason}\nThe lures could not be removed after this error: ${steps.join('; ')}.`
				);
			}
			throw error;
		}
	} else {
		printed = render(batch, entries, opts.format);
		await deps.api.confirmLures(created.id, batch.batch_id, names);
	}

	const state: InstallState = {
		appId: created.id,
		appName: app,
		environment: opts.environment,
		written: write,
		header: batch.block.header,
		footer: batch.block.footer,
		lures: batch.lures.map((lure) => ({
			id: lure.id,
			type: lure.type,
			variables: { ...names[lure.id] },
			fingerprints: Object.fromEntries(lure.variables.map((v) => [v.role, fingerprint(v.value)])),
		})),
	};
	saveInstall(project, state);

	return write ? { status: 'written', warnings } : { status: 'printed', printed, warnings };
}
