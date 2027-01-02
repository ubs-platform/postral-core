const { resolve } = require('path');

// Nest ignores the outDir of the tsconfig here and would write into dist.
module.exports = (options) => ({
    ...options,
    output: {
        ...options.output,
        path: resolve(__dirname, '../../dist_postral/.backend'),
        filename: 'main.js',
    },
});
