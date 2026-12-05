import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Profile, Snippet, SnippetContext } from './types.js';

const ROUTES = ['/backup.sql', '/.env.bak', '/storage/dump.zip'];

function phpString(value: string): string {
	return `'${value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
}

function routesSnippet(ctx: SnippetContext): Snippet {
	const base = `${ctx.apiUrl.replace(/\/+$/, '')}/v1/apps/${ctx.appId}/hits`;
	const paths = ROUTES.map((r) => phpString(r)).join(', ');
	const content = `<?php

use Illuminate\\Http\\Request;
use Illuminate\\Support\\Facades\\Http;
use Illuminate\\Support\\Facades\\Route;

foreach ([${paths}] as $decoy) {
    Route::any($decoy, function (Request $request) use ($decoy) {
        $ip = (string) $request->ip();
        $userAgent = $request->userAgent();

        // Reported after the response, one second later. Never throws, always 404.
        dispatch(function () use ($decoy, $ip, $userAgent) {
            try {
                sleep(1);
                Http::withToken((string) config('services.${ctx.configKey}.token'))
                    ->timeout(3)
                    ->post(${phpString(base)}, [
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
	return { title: 'Decoy routes', path: 'routes/web.php', content };
}

function configSnippet(ctx: SnippetContext): Snippet {
	const content = `// In config/services.php, inside the returned array.
// The token goes through config so it survives \`config:cache\`.
${phpString(ctx.configKey)} => [
    'token' => env("${ctx.envVariable}"),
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
	snippets: (ctx) => [routesSnippet(ctx), configSnippet(ctx), robotsSnippet()],
};
