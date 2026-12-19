import { defineConfig, loadEnv } from 'vite';
import path from "node:path";


// https://vitejs.dev/config
export default defineConfig(config => {
    const env = loadEnv(config.mode, process.cwd(), "");

    return {
        resolve: {
            alias: [
                // The ESM build locates its preload script through import.meta.url, which is empty in the CommonJS main bundle
                {
                    find: /^@ghostery\/adblocker-electron$/,
                    replacement: path.resolve(__dirname, "../../node_modules/@ghostery/adblocker-electron/dist/commonjs/index.js")
                }
            ]
        },
        build: {
            outDir: ".vite/main",
            rolldownOptions: {
                external: ["xosms"]
            }
        },
        define: {
            YTMD_UPDATE_FEED_OWNER: env.YTMD_UPDATE_FEED_OWNER ? JSON.stringify(env.YTMD_UPDATE_FEED_OWNER) : null,
            YTMD_UPDATE_FEED_REPOSITORY: env.YTMD_UPDATE_FEED_REPOSITORY ? JSON.stringify(env.YTMD_UPDATE_FEED_REPOSITORY) : null,
            YTMD_DISABLE_UPDATES: env.NODE_ENV !== "production",

            LASTFM_API_KEY: env.LASTFM_API_KEY ? JSON.stringify(env.LASTFM_API_KEY) : null,
            LASTFM_API_SECRET: env.LASTFM_API_SECRET ? JSON.stringify(env.LASTFM_API_SECRET) : null,
        }
    }
});
