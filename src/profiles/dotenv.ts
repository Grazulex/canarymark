import type { Profile } from './types.js';

export const dotenv: Profile = {
	name: 'dotenv',
	detect: () => true,
	targets: { env: '.env', example: '.env.example' },
};
