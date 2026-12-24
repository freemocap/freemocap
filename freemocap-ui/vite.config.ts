import {rmSync} from 'node:fs'
import path from 'node:path'
import {defineConfig, searchForWorkspaceRoot} from 'vite'
import react from '@vitejs/plugin-react'
import electron from 'vite-plugin-electron/simple'
import pkg from './package.json'
import {clientAliases, clientRoot} from './tools/local-client.mjs'

// https://vitejs.dev/config/
export default defineConfig(({command}) => {
    rmSync('dist-electron', {recursive: true, force: true})

    const isServe = command === 'serve'
    const isBuild = command === 'build'
    const sourcemap = isServe || !!process.env.VSCODE_DEBUG

    return {
        resolve: {
            alias: [
                ...(isServe ? clientAliases : []),
                {find: '@', replacement: path.join(__dirname, 'src')},
            ],
        },
        plugins: [
            // Exclude worker files from React fast-refresh — the @react-refresh
            // preamble references `window` which doesn't exist in worker scope.
            react({ exclude: [/\.worker\.[jt]sx?$/] }),
            electron({
                main: {
                    // Shortcut of `build.lib.entry`
                    entry: 'electron/main/index.ts',
                    onstart(args) {
                        if (process.env.VSCODE_DEBUG) {
                            console.log(/* For `.vscode/.debug.script.mjs` */'[startup] Electron App')
                        } else {
                            args.startup()
                        }
                    },
                    vite: {
                        build: {
                            sourcemap,
                            minify: isBuild,
                            outDir: 'dist-electron/main',
                            rollupOptions: {
                                external: Object.keys('dependencies' in pkg ? pkg.dependencies : {}),
                            },
                        },
                    },
                },
                preload: {
                    // Shortcut of `build.rollupOptions.input`.
                    // Preload scripts may contain Web assets, so use the `build.rollupOptions.input` instead `build.lib.entry`.
                    input: 'electron/preload/index.ts',
                    vite: {
                        build: {
                            sourcemap: sourcemap ? 'inline' : undefined, // #332
                            minify: isBuild,
                            outDir: 'dist-electron/preload',
                            rollupOptions: {
                                external: Object.keys('dependencies' in pkg ? pkg.dependencies : {}),
                            },
                        },
                    },
                },
                // Ployfill the Electron and Node.js API for Renderer process.
                // If you want use Node.js in Renderer process, the `nodeIntegration` needs to be enabled in the Main process.
                // See 👉 https://github.com/electron-vite/vite-plugin-electron-renderer
                renderer: {},
            }),
        ],
        build: {
            // The pipeline editor is a second page; a later pop-up window loads it beside the app.
            rollupOptions: {input: {main: path.join(__dirname, 'index.html'), pipelineEditor: path.join(__dirname, 'pipeline-editor.html')}},
        },
        worker: {
            format: "es",
            // Apply React JSX transform in workers without fast-refresh (no window).
            plugins: () => [react({ fastRefresh: false })],
        },
        optimizeDeps: {exclude: ['@freemocap/client']},
        server: {
            fs: {allow: [searchForWorkspaceRoot(process.cwd()), clientRoot]},
            ...(process.env.VSCODE_DEBUG
            ? (() => {
                const url = new URL(pkg.debug.env.VITE_DEV_SERVER_URL)
                return {
                    host: url.hostname,
                    port: +url.port,
                    headers: {
                        "Cross-Origin-Opener-Policy": "same-origin",
                        "Cross-Origin-Embedder-Policy": "require-corp",
                    },
                }
            })()
            : { host: '0.0.0.0' }),
        },
        clearScreen: false,
    }
})
