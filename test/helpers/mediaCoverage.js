const onSpawn = require('process-on-spawn');

const encoder = require.resolve('../../api/utils/media/encode');
const glbWorker = require.resolve('../../api/utils/glbWorker');

// nyc injects a preload after spawn() receives the renderer's minimal env.
// It calls process.binding(), which Node forbids under --permission.
// Keep coverage in the parent and preserve the renderers' permission model.
// On Linux the executable is prlimit, so identify the script by its argument.
onSpawn.addListener((options) => {
  const { args, env } = options;
  if (args.includes(encoder) || args.includes(glbWorker))
    delete env.NODE_OPTIONS;
});
