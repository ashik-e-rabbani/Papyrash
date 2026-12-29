interface LaunchParams { readonly files: readonly FileSystemHandle[] }
interface Window { launchQueue?: { setConsumer(run: (params: LaunchParams) => void): void } }
interface InstallPromptEvent extends Event { prompt(): Promise<unknown> }
interface WindowEventMap { beforeinstallprompt: InstallPromptEvent }
