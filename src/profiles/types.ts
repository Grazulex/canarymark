export type Snippet = {
	title: string;
	/** Where the user should put the content, relative to the project root. */
	path: string;
	content: string;
};

/** Everything a snippet needs; names come from the API response, never from the profile. */
export type SnippetContext = {
	/** Where the app reports a hit: `hits_url` exactly as the API returned it. */
	hitsUrl: string;
	/** Key under `services` in config/services.php. */
	configKey: string;
	/** Environment variable holding the app token. */
	envVariable: string;
};

export interface Profile {
	name: 'laravel' | 'dotenv';
	detect(dir: string): boolean;
	targets: { env: string; example: string };
	configCachePath?: string;
	snippets?(ctx: SnippetContext): Snippet[];
}
