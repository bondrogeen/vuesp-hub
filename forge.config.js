const { FusesPlugin } = require('@electron-forge/plugin-fuses');
const { FuseV1Options, FuseVersion } = require('@electron/fuses');

const packagerIgnore = file => {
  if (!file) return false;
  const packagedRoots = ['/.vite', '/node_modules', '/public', '/package.json'];
  return !packagedRoots.some(root => file === root || file.startsWith(`${root}/`));
};

module.exports = {
  packagerConfig: {
    asar: {
      unpack: '**/{.vite/build/script-runner.cjs,.vite/build/module-runner.cjs,.vite/build/voice-worker.cjs,node_modules/ffmpeg-static/**,node_modules/sherpa-onnx-*/**}',

    },
    extraResource: ['dist/web', 'resources/tray'],
    extendInfo: { LSUIElement: true },
    executableName: 'vuesp-hub',
    ignore: packagerIgnore,
  },
  rebuildConfig: {},
  hooks: {
    postMake: async (_forgeConfig, makeResults) => {
      const { patchDebResults } = await import('./scripts/patch-deb.mjs');
      await patchDebResults(makeResults);
      return makeResults;
    },
  },
  makers: [
    {
      name: '@electron-forge/maker-squirrel',
      config: {},
    },
    {
      name: '@electron-forge/maker-zip',
      platforms: ['darwin'],
    },
    {
      name: '@electron-forge/maker-deb',
      config: {
        options: {
          icon: {
            '16x16': 'resources/icons/16x16.png',
            '32x32': 'resources/icons/32x32.png',
            '64x64': 'resources/icons/64x64.png',
            '128x128': 'resources/icons/128x128.png',
            '256x256': 'resources/icons/256x256.png',
            '512x512': 'resources/icons/512x512.png',
          },
          maintainer: 'Roman Bondarev <bondrogeen@gmail.com>',
          homepage: 'https://vuesp.ru',
          productDescription:
            'Runs in the background in the system tray and is configured in the web interface.\n\nSupports Vuesp devices, Modbus, automations and scripts without cloud or account.',
          categories: ['Utility', 'Network'],
          bin: 'vuesp-hub',
          scripts: {
            prerm: 'resources/linux/prerm',
          },
        },
      },
    },
    {
      name: '@electron-forge/maker-rpm',
      config: {},
    },
  ],
  plugins: [
    {
      name: '@electron-forge/plugin-auto-unpack-natives',
      config: {},
    },
    {
      name: '@electron-forge/plugin-vite',
      config: {
        // `build` can specify multiple entry builds, which can be Main process, Preload scripts, Worker process, etc.
        // If you are familiar with Vite configuration, it will look really familiar.
        build: [
          {
            // `entry` is just an alias for `build.lib.entry` in the corresponding file of `config`.
            entry: 'src/main.ts',
            config: 'vite.main.config.mjs',
            target: 'main',
          },
          {
            entry: 'src/preload.ts',
            config: 'vite.preload.config.mjs',
            target: 'preload',
          },
        ],
        renderer: [
          {
            name: 'main_window',
            config: 'vite.renderer.config.mjs',
          },
        ],
      },
    },
    // Fuses are used to enable/disable various Electron functionality
    // at package time, before code signing the application
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableCookieEncryption]: true,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
    }),
  ],
};
