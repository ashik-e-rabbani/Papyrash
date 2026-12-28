interface LaunchParams { readonly files: readonly FileSystemHandle[] }
interface Window { launchQueue?: { setConsumer(run: (params: LaunchParams) => void): void } }
