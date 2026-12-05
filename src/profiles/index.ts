import { dotenv } from './dotenv.js';
import { laravel } from './laravel.js';
import type { Profile } from './types.js';

export const profiles: Profile[] = [laravel, dotenv];

export function detectProfile(dir: string): Profile {
	return profiles.find((p) => p.detect(dir)) ?? dotenv;
}
