#!/usr/bin/env sh
# Genera un informe LCOV por workspace con la cobertura nativa de Node 22
# (`--experimental-test-coverage` + reporter `lcov`), sin dependencias extra.
#
# Se ejecuta desde la raíz del repositorio a propósito: las rutas `SF:` del
# informe quedan relativas a la raíz (apps/web/src/...), que es como Sonar las
# resuelve. Cada workspace escribe en su propio `coverage/lcov.info` ignorado
# por Git.
set -eu

coverage() {
  workspace="$1"
  shift
  mkdir -p "$workspace/coverage"
  node --import tsx --test \
    --experimental-test-coverage \
    --test-reporter=spec --test-reporter-destination=stdout \
    --test-reporter=lcov --test-reporter-destination="$workspace/coverage/lcov.info" \
    --test-coverage-exclude='**/test/**' \
    --test-coverage-exclude='**/*.test.ts' \
    "$@"
}

coverage packages/domain packages/domain/test/*.test.ts
coverage packages/protocol packages/protocol/test/*.test.ts
coverage packages/content packages/content/test/*.test.ts
coverage apps/server apps/server/test/*.test.ts
coverage apps/web apps/web/test/*.test.ts
coverage apps/playtest-bots apps/playtest-bots/test/*.test.ts
