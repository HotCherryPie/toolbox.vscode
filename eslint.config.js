import { getTsConfigIncludedFiles } from '@(67)/configs.js/utils';

import { base } from './eslint.config.base.js';

export default base({ tooling: getTsConfigIncludedFiles('./tsconfig.tooling.json') }, [
  {
    name: 'common',
    rules: {
      'unicorn/consistent-boolean-name': ['error', { prefixes: { with: true } }],
    },
  },
  {
    name: 'overrides-for-extensions',
    files: ['./extensions/**/*'],
    rules: {
      'unicorn/no-top-level-side-effects': 'off',
    },
  },
]);
