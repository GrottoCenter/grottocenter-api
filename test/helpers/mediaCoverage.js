const onSpawn = require('process-on-spawn');

const encoder = require.resolve('../../api/utils/media/encode');

// nyc injects a preload after spawn() receives the renderer's minimal env.
// It calls process.binding(), which Node forbids under --permission.
// Keep coverage in the parent and preserve the encoder's production sandbox.
// On Linux the executable is prlimit, so identify the script by its argument.
onSpawn.addListener((options) => {
  const { args, env } = options;
  if (args.includes(encoder)) delete env.NODE_OPTIONS;
});
