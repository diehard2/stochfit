import type { ForgeConfig } from '@electron-forge/shared-types';
import { MakerSquirrel } from '@electron-forge/maker-squirrel';
import { MakerZIP } from '@electron-forge/maker-zip';
import { VitePlugin } from '@electron-forge/plugin-vite';
import { cpSync, existsSync, readFileSync } from 'fs';
import { join, resolve } from 'path';

// Modules the main process require()s at runtime because vite.main.config.ts
// marks them external. The Forge Vite plugin packages only .vite/, so without
// the packageAfterCopy hook below they are missing from the installed app.
const RUNTIME_MODULES = ['koffi', 'h5wasm'];

// Copy a module and its runtime dependencies into the packaged app's node_modules.
// Optional dependencies are followed when installed: koffi 3 ships its native
// binary as a per-platform optional package (@koromix/koffi-<platform>-<arch>),
// and npm installs only the one matching this machine.
function copyModuleTree(name: string, buildPath: string, seen = new Set<string>(), optional = false): void {
  if (seen.has(name)) return;
  seen.add(name);
  const src = resolve(__dirname, 'node_modules', name);
  if (!existsSync(src)) {
    if (optional) return;
    throw new Error(`Runtime module not installed: ${name} (run npm ci)`);
  }
  cpSync(src, join(buildPath, 'node_modules', name), { recursive: true, dereference: true });
  const pkg = JSON.parse(readFileSync(join(src, 'package.json'), 'utf8'));
  for (const dep of Object.keys(pkg.dependencies ?? {})) copyModuleTree(dep, buildPath, seen);
  for (const dep of Object.keys(pkg.optionalDependencies ?? {})) copyModuleTree(dep, buildPath, seen, true);
}

const libExt    = process.platform === 'win32' ? '.dll' : process.platform === 'darwin' ? '.dylib' : '.so';
const libPrefix = process.platform === 'win32' ? '' : 'lib';

// Include a build artifact only when it actually exists.
function opt(...paths: string[]): string[] {
  return paths.filter(p => existsSync(resolve(__dirname, p)));
}

// MakerDMG uses appdmg which has macOS-only native binaries — load it only on
// macOS so that `npm install` succeeds on Windows/Linux (optionalDependency).
const makers: ForgeConfig['makers'] = [
  new MakerSquirrel({ authors: 'StochFit Contributors' }),
  new MakerZIP({}, ['linux']),
];

if (process.platform === 'darwin') {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { MakerDMG } = require('@electron-forge/maker-dmg');
    makers.push(new MakerDMG({}, ['darwin']));
  } catch {
    // maker-dmg not installed (non-macOS environment)
  }
}

const config: ForgeConfig = {
  outDir: '../build/electron',
  packagerConfig: {
    asar: false,
    name: 'StochFit',
    executableName: 'stochfit',
    extraResource: [
      // Core native libraries
      `../build/Release/bin/${libPrefix}stochfit${libExt}`,
      `../build/Release/bin/${libPrefix}levmardll${libExt}`,

      // OpenMP runtime — not present on stock macOS or Windows.
      // On macOS: libomp.dylib (copied from Homebrew by CMake).
      // On Windows: libomp.dll (LLVM OpenMP runtime, copied from the LLVM install by CMake).
      //   Never vcomp140.dll: both native DLLs share one process and must use one runtime.
      // On Linux: libgomp is a system package; not bundled.
      ...opt('../build/Release/bin/libomp.dylib'),   // macOS
      ...opt('../build/Release/bin/libomp.dll'),     // Windows

      '../resources/test1refl.txt',
    ],
  },
  rebuildConfig: {
    onlyModules: ['koffi'],
  },
  hooks: {
    packageAfterCopy: async (_forgeConfig, buildPath) => {
      for (const m of RUNTIME_MODULES) copyModuleTree(m, buildPath);
    },
  },
  makers,
  plugins: [
    new VitePlugin({
      build: [
        { entry: 'src/main/index.ts', config: 'vite.main.config.ts', target: 'main' },
        { entry: 'src/preload/index.ts', config: 'vite.preload.config.ts', target: 'preload' },
      ],
      renderer: [
        { name: 'main_window', config: 'vite.renderer.config.ts' },
      ],
    }),
  ],
};

export default config;
