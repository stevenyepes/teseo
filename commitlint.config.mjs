export default {
  extends: ['@commitlint/config-conventional'],
  rules: {
    'scope-enum': [2, 'always', ['app', 'cli', 'db', 'sync', 'ci', 'deps', 'docs', 'e2e']],
  },
};
