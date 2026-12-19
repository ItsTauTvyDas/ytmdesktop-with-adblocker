export {}

declare global {
    interface Window {
        __YTMD_HOOK__: {
            ytmPlayerController: any,
            ytmStateStore: any
        }
        __YTMD_YOUTUBE_NONSTOP_MARK_INTERACTION__?: () => void
        __YTMD_ALLOW_PLAYBACK__?: () => void
    }
}