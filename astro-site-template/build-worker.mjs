/**
 * Astro build worker — runs as a standalone Node.js child process.
 *
 * Usage: node astro-build-worker.mjs <astroDir>
 *
 * This script is forked from astro-builder.ts because:
 * 1. Astro uses dynamic requires, native binaries, and ESM internals that break webpack bundling
 * 2. Running as a child process lets Node.js resolve all deps from node_modules at runtime
 * 3. On Vercel, /var/task/node_modules/ has everything — no need for webpack to trace it
 */

import { build } from 'astro'
import tailwindcssVite from '@tailwindcss/vite'
import path from 'path'

/**
 * Astro 5 prints an attribute value without escaping it when the value parses
 * as an http(s) URL and contains `&`, so a quote in a business name could end
 * the attribute and add an event handler. Astro 6 dropped that special case;
 * this drops it from the copy bundled into each build, so it needs no install
 * step. If the code is not found the build fails instead of printing the page
 * unescaped. Remove this once the template is on an Astro without `isHttpUrl`.
 */
const UNESCAPED_URL_BRANCH = /if \(typeof value === "string" && value\.includes\("&"\) && isHttpUrl\(value\)\) \{\s*return markHTMLString\(` \$\{key\}="\$\{toAttributeString\(value, false\)\}"`\);\s*\}/
let attributesEscaped = false
const escapeUrlAttributes = {
    name: 'tendso:escape-url-attributes',
    enforce: 'pre',
    transform(code, id) {
        if (!/\/astro\/dist\/runtime\/server\/render\/util\.js(?:\?|$)/.test(id.replaceAll('\\', '/'))) return
        const patched = code.replace(UNESCAPED_URL_BRANCH, '')
        if (patched === code) throw new Error('Astro attribute escaping changed; review escapeUrlAttributes in build-worker.mjs')
        attributesEscaped = true
        return { code: patched, map: null }
    },
}

const astroDir = process.argv[2]
if (!astroDir) {
    console.error('Usage: node astro-build-worker.mjs <astroDir>')
    process.exit(1)
}

try {
    await build({
        root: astroDir,
        configFile: false,
        output: 'static',
        logLevel: 'silent',
        // Astro writes content cache to cacheDir (defaults to node_modules/.astro/)
        // On Vercel the symlinked node_modules is read-only, so redirect to the writable build dir
        cacheDir: path.join(astroDir, '.astro-cache'),
        vite: {
            plugins: [escapeUrlAttributes, tailwindcssVite()],
            build: { cssMinify: true },
            // Vite cache must also be writable — defaults to node_modules/.vite/
            cacheDir: path.join(astroDir, '.vite-cache'),
        },
        build: {
            inlineStylesheets: 'always',
        },
    })
    if (!attributesEscaped) throw new Error('Astro attribute escaping was not patched')
    console.log('ASTRO_BUILD_SUCCESS')
} catch (error) {
    console.error('ASTRO_BUILD_ERROR:', error.message || error)
    process.exit(1)
}
