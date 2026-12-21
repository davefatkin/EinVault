import adapter from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import tailwindcss from '@tailwindcss/vite';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

export default defineConfig(() => {
	// Vite HMR injects inline scripts into the dev server response that bypass
	// SvelteKit's nonce machinery, so dev needs `'unsafe-inline'` to function.
	// CSP Level 3 (all modern browsers) ignores `'unsafe-inline'` when a nonce is
	// also present, so production gets a strict nonce-only policy.
	const dev = process.env.NODE_ENV !== 'production';

	// Checked in buildStart, not while the config resolves: `svelte-kit sync`,
	// svelte-check and editor tooling all resolve it with command 'build' without
	// building anything, and must not trip the guard.
	const requireProductionBuild: Plugin = {
		name: 'require-production-build',
		apply: 'build',
		buildStart() {
			if (dev) {
				throw new Error('vite.config.ts: NODE_ENV must be "production" during build');
			}
		}
	};

	return {
		plugins: [
			requireProductionBuild,
			tailwindcss(),
			sveltekit({
				adapter: adapter({
					out: 'build'
				}),
				preprocess: vitePreprocess(),
				csp: {
					mode: 'nonce',
					directives: {
						'default-src': ['self'],
						'script-src': dev ? ['self', 'unsafe-inline'] : ['self'],
						'style-src': ['self', 'unsafe-inline'],
						'font-src': ['self'],
						'img-src': ['self', 'data:', 'blob:'],
						'media-src': ['self', 'blob:'],
						'connect-src': ['self'],
						'frame-ancestors': ['none'],
						'base-uri': ['self'],
						'form-action': ['self']
					}
				}
			})
		],
		server: {
			host: '127.0.0.1',
			port: 5173
		},
		test: {
			include: ['src/**/*.test.ts', 'tests/**/*.test.ts'],
			environment: 'node',
			setupFiles: ['./src/vitest.setup.ts']
		}
	};
});
