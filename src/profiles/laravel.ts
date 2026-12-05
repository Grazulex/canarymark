import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CliError } from '../utils/errors.js';
import type { Profile, Snippet, SnippetContext } from './types.js';

const ROUTES = ['/backup.sql', '/.env.bak', '/storage/dump.zip'];

function phpString(value: string): string {
	return `'${value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
}

const NAME = /^[A-Za-z0-9_]+$/;

function assertName(label: string, value: string): void {
	if (!NAME.test(value)) {
		throw new CliError(`Invalid ${label} "${value}": only letters, digits and underscores.`);
	}
}

function routesSnippet(ctx: SnippetContext): Snippet {
	const paths = ROUTES.map((r) => phpString(r)).join(', ');
	// Appended to an existing routes/web.php: no opening tag and no `use` line, so it cannot clash
	// with the file's own imports. GET (and HEAD) only: the CSRF check of the `web` group never
	// answers 419 before the decoy.
	const content = `foreach ([${paths}] as $decoy) {
    \\Illuminate\\Support\\Facades\\Route::get($decoy, function (\\Illuminate\\Http\\Request $request) use ($decoy) {
        $ip = (string) $request->ip();
        $userAgent = $request->userAgent();

        // Reported after the response, one second later. Never throws, always 404.
        dispatch(function () use ($decoy, $ip, $userAgent) {
            try {
                sleep(1);
                \\Illuminate\\Support\\Facades\\Http::withToken((string) config('services.${ctx.configKey}.token'))
                    ->timeout(3)
                    ->post(${phpString(ctx.hitsUrl)}, [
                        'route' => $decoy,
                        'ip' => $ip,
                        'user_agent' => $userAgent,
                    ]);
            } catch (\\Throwable) {
                // Swallowed on purpose: a decoy must never break the app.
            }
        })->afterResponse();

        abort(404);
    });
}
`;
	return { title: 'Append to routes/web.php', path: 'routes/web.php', content };
}

function configSnippet(ctx: SnippetContext): Snippet {
	const content = `// In config/services.php, inside the returned array.
// The token goes through config so it survives \`config:cache\`.
${phpString(ctx.configKey)} => [
    'token' => env(${phpString(ctx.envVariable)}),
],
`;
	return { title: 'Token entry', path: 'config/services.php', content };
}

function robotsSnippet(): Snippet {
	const content = `${ROUTES.map((r) => `Disallow: ${r}`).join('\n')}\n`;
	return { title: 'robots.txt lines', path: 'public/robots.txt', content };
}

export const laravel: Profile = {
	name: 'laravel',
	detect(dir) {
		try {
			const composer = JSON.parse(readFileSync(join(dir, 'composer.json'), 'utf8'));
			return (
				typeof composer === 'object' &&
				composer !== null &&
				(typeof composer.require?.['laravel/framework'] === 'string' ||
					typeof composer['require-dev']?.['laravel/framework'] === 'string')
			);
		} catch {
			return false;
		}
	},
	targets: { env: '.env', example: '.env.example' },
	configCachePath: 'bootstrap/cache/config.php',
	snippets: (ctx) => {
		assertName('config key', ctx.configKey);
		assertName('environment variable name', ctx.envVariable);
		if (/[\r\n]/.test(ctx.hitsUrl) || !/^https?:\/\//.test(ctx.hitsUrl)) {
			throw new CliError('The CanaryMark API returned an invalid hits URL.');
		}
		return [routesSnippet(ctx), configSnippet(ctx), robotsSnippet()];
	},
};
