$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
$workingTree = git rev-parse --show-toplevel
if ($LASTEXITCODE -ne 0) { throw 'Cannot resolve the development working tree.' }
Set-Location -LiteralPath $workingTree
[Environment]::CurrentDirectory = (Get-Location).ProviderPath
$launchArgs = $args
if ($launchArgs.Count -eq 0) { $launchArgs = @('--workbench') }

function Get-DevelopmentFingerprint {
    $revision = git rev-parse HEAD
    if ($LASTEXITCODE -ne 0) { throw 'Cannot read the development revision.' }
    $inputs = git -c core.quotepath=false ls-files --cached --others --exclude-standard -- src components examples electron.vite.config.ts tsconfig.json package.json package-lock.json .node-version 'scripts/build-*.mjs'
    if ($LASTEXITCODE -ne 0) { throw 'Cannot list the development source files.' }
    $records = [Text.StringBuilder]::new($revision)
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        foreach ($file in $inputs) {
            if ([IO.File]::Exists($file)) {
                $stream = [IO.File]::OpenRead($file)
                try { $digest = [Convert]::ToBase64String($sha.ComputeHash($stream)) }
                finally { $stream.Dispose() }
                [void]$records.AppendLine("$file $digest")
            }
        }
        return [Convert]::ToBase64String($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($records.ToString())))
    } finally { $sha.Dispose() }
}

function Test-DevelopmentOutput {
    foreach ($file in @(
        'out/main/index.js', 'out/renderer/index.html',
        'dist/component-prototype/host/package.json', 'dist/component-prototype/host/main.mjs',
        'dist/component-prototype/music/component.js', 'dist/component-prototype/music/component.css',
        'dist/component-prototype/music/component.json', 'dist/component-prototype/prompts/component.js',
        'dist/component-prototype/prompts/component.css', 'dist/component-prototype/prompts/component.json',
        'dist/component-prototype/toolkit-recorder/recorder.js',
        'dist/component-prototype/host/assets-window.mjs',
        'dist/component-prototype/host/assets-preload.cjs',
        'dist/component-prototype/host/assets-bridge.mjs',
        'dist/component-prototype/assets/index.html',
        'dist/component-prototype/assets/style.css',
        'dist/component-prototype/assets/tokens.css',
        'dist/component-prototype/assets/editorWindow.css',
        'dist/component-prototype/assets/app.js',
        'dist/component-prototype/assets/library.mjs',
        'dist/component-prototype/host/workflow-window.mjs',
        'dist/component-prototype/workflow/index.html',
        'dist/component-prototype/workflow/workflow.js',
        'dist/component-prototype/workflow/workflow.css',
        'dist/component-prototype/workflow/THIRD-PARTY-NOTICES.txt'
    )) {
        if (-not [IO.File]::Exists($file)) { return $false }
    }
    return $true
}

$cache = [IO.Directory]::CreateDirectory((Join-Path (Get-Location) '.cache/desktop-development')).FullName
$stamp = Join-Path $cache 'source.sha256'
# An exclusive file handle is released by Windows even if a build process is interrupted.
$lockPath = Join-Path $cache 'build.lock'
$lock = $null
try {
    while (-not $lock) {
        try { $lock = [IO.File]::Open($lockPath, 'OpenOrCreate', 'ReadWrite', 'None') }
        catch {
            if (($_.Exception.GetBaseException().HResult -band 0xffff) -notin @(32, 33)) { throw }
            Start-Sleep -Milliseconds 300
        }
    }
    $fingerprint = Get-DevelopmentFingerprint
    while (-not ([IO.File]::Exists($stamp) -and [IO.File]::ReadAllText($stamp) -eq $fingerprint -and (Test-DevelopmentOutput))) {
        [IO.File]::Delete($stamp)
        foreach ($module in '@xyflow/react', 'esbuild', 'react', 'react-dom', 'lucide-react') {
            if (-not [IO.File]::Exists("components/workflow/node_modules/$module/package.json")) {
                throw 'Missing Workflow dependencies. Run npm ci --prefix components/workflow --ignore-scripts --include=dev in the project folder.'
            }
        }
        Write-Host 'Building the current FitBay development sources...'
        # Limit the bundler's native pools and eager memory commits only in its child process.
        $log = Join-Path $cache 'build.log'
        & $env:ComSpec /d /c 'set "RAYON_NUM_THREADS=2" && set "TOKIO_WORKER_THREADS=2" && set "MIMALLOC_EAGER_COMMIT=0" && set "MIMALLOC_ARENA_EAGER_COMMIT=0" && set "MIMALLOC_PURGE_DELAY=0" && npm.cmd run build:prototype > ".cache\desktop-development\build.log" 2>&1'
        if ($LASTEXITCODE -ne 0) {
            Get-Content -LiteralPath $log -Tail 18 -Encoding UTF8
            throw "Build failed. Read $log for the complete output. FitBay was not launched."
        }
        if (-not (Test-DevelopmentOutput)) { throw 'The development build is incomplete.' }
        $afterBuild = Get-DevelopmentFingerprint
        if ($fingerprint -eq $afterBuild) { [IO.File]::WriteAllText($stamp, $fingerprint) }
        $fingerprint = $afterBuild
    }
    & (Join-Path $PSScriptRoot 'open-workbench.cmd') @launchArgs
    exit $LASTEXITCODE
} finally {
    if ($lock) { $lock.Dispose() }
}
