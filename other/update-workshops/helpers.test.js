import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
	canUpdateWorkflowFiles,
	isWorkflowScopeError,
	parseOAuthScopes,
	partitionFilesByWorkflow,
	workflowScopeHint,
} from './helpers.js'

const currentDirectory = path.dirname(fileURLToPath(import.meta.url))

assert.equal(parseOAuthScopes(null), null)
assert.equal(parseOAuthScopes(undefined), null)

assert.deepEqual(parseOAuthScopes('repo, workflow, read:org'), [
	'repo',
	'workflow',
	'read:org',
])
assert.deepEqual(parseOAuthScopes(''), [])

// classic PAT without workflow scope cannot update workflow files (aha)
assert.equal(canUpdateWorkflowFiles(['repo']), false)
assert.equal(canUpdateWorkflowFiles(['repo', 'workflow']), true)

assert.equal(canUpdateWorkflowFiles(null), true)
assert.equal(canUpdateWorkflowFiles([]), true)

// detects GitHub workflow-scope push rejection (aha)
assert.equal(
	isWorkflowScopeError({
		message: 'Command failed with exit code 1: git push',
		stderr:
			' ! [remote rejected] main -> main (refusing to allow a Personal Access Token to create or update workflow `.github/workflows/validate.yml` without `workflow` scope)',
	}),
	true,
)
assert.equal(isWorkflowScopeError(new Error('Authentication failed')), false)

assert.deepEqual(
	partitionFilesByWorkflow([
		'package.json',
		'.github/workflows/validate.yml',
		'epicshop/fly.yaml',
	]),
	{
		nonWorkflowFiles: ['package.json', 'epicshop/fly.yaml'],
		workflowFiles: ['.github/workflows/validate.yml'],
	},
)

assert.match(workflowScopeHint(), /workflow/)
assert.match(workflowScopeHint(), /WORKSHOP_UPDATE_TOKEN/)

const canonicalDeployWorkflow = fs.readFileSync(
	path.join(currentDirectory, 'canonical', 'deploy.yml'),
	'utf8',
)
const generateCommand = 'npm run generate --if-present'
const typecheckCommand = 'npm run typecheck --if-present'
const setupJob = canonicalDeployWorkflow
	.split('  setup:\n')[1]
	.split('  tests:\n')[0]
assert.match(setupJob, /^    timeout-minutes: 30$/m)
assert.match(setupJob, /^          npm_config_timing: true$/m)
const addRepoStep = setupJob
	.split('      - name: ▶️ Add repo\n')[1]
	.split('      - name: ')[0]
const addRepoEnv = addRepoStep
	.split('        env:\n')[1]
	.split('        run:')[0]
assert.match(addRepoEnv, /^          NPM_CONFIG_AUDIT: 'false'$/m)
assert.match(addRepoEnv, /^          NPM_CONFIG_FUND: 'false'$/m)

// Generate app artifacts before checking project references (aha).
assert.ok(canonicalDeployWorkflow.includes(generateCommand))
assert.ok(canonicalDeployWorkflow.includes(typecheckCommand))
assert.ok(
	canonicalDeployWorkflow.indexOf(generateCommand) <
		canonicalDeployWorkflow.indexOf(typecheckCommand),
)
assert.doesNotMatch(
	canonicalDeployWorkflow,
	/run: npm run typecheck(?:\r?\n|$)/,
)

const testJob = canonicalDeployWorkflow
	.split('  tests:\n')[1]
	.split('  deploy:\n')[0]
assert.match(testJob, /^    runs-on: ubuntu-24\.04$/m)
assert.match(
	testJob,
	/if \[ -f package-lock\.json \]; then\s+npm ci\s+else\s+npm install\s+fi/,
)
assert.match(
	testJob,
	/node-version: 24\s+- name: 🎭 Install Playwright browser[\s\S]*?node-version: 26\s+- name: ◭ Generate Prisma clients/,
)

console.log('helpers.test.js: all assertions passed')
