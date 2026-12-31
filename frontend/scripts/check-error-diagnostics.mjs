#!/usr/bin/env node
import assert from 'node:assert/strict'
import { runnerImport } from 'vite'

const { formatErrorDiagnostics } = (await runnerImport('./src/utils/errorDiagnostics.ts', { configFile: false })).module
const diagnostics = formatErrorDiagnostics({
  type: 'compile_error',
  summary: '1 error',
  message: 'use of undeclared identifier BROKEN_CALL',
  suggestion: 'Declare the symbol or replace it with a value.',
  errors: [
    {
      line: 3,
      column: 10,
      severity: 'error',
      message: 'use of undeclared identifier BROKEN_CALL',
      sourceLine: '  return BROKEN_CALL;',
      caret: '         ^',
      suggestion: 'Replace BROKEN_CALL with a declared variable.',
      notes: ['expanded from macro KERNEL_ENTRY'],
    },
  ],
})

assert.match(diagnostics, /^type: compile_error/m)
assert.match(diagnostics, /^summary: 1 error/m)
assert.match(diagnostics, /^line 3:10 error: use of undeclared identifier BROKEN_CALL/m)
assert.match(diagnostics, /^hint: Replace BROKEN_CALL with a declared variable\./m)
assert.match(diagnostics, /^note: expanded from macro KERNEL_ENTRY/m)

const rateLimitDiagnostics = formatErrorDiagnostics({
  type: 'rate_limit',
  message: 'Too many requests',
  retryAfter: 15,
})
assert.match(rateLimitDiagnostics, /^retryAfter: 15s/m)

console.log('Error diagnostics check passed')
