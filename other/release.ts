import { execFileSync, spawnSync } from 'node:child_process'
import path from 'path'
import { createProjectGraphAsync, workspaceRoot } from '@nx/devkit'
import fs from 'fs-extra'
import {
	releaseChangelog,
	releasePublish,
	releaseVersion,
} from 'nx/release/index.js'
import { findMatchingProjects } from 'nx/src/utils/find-matching-projects.js'
import { default as yargs } from 'yargs'

type ProjectGraph = Awaited<ReturnType<typeof createProjectGraphAsync>>
type VersionData = Record<
	string,
	{ newVersion?: string | null; currentVersion?: string | null }
>

function requireProjectNode(graph: ProjectGraph, project: string) {
	const projectNode = graph.nodes[project]
	if (!projectNode) {
		throw new Error(
			`ahhhhhhhhhhhhhhhhhh! This should be unpossible! There is no projectNode in graph.nodes for "${project}"`,
		)
	}
	return projectNode
}

function latestTaggedVersion() {
	try {
		const tag = execFileSync('git', ['describe', '--tags', '--abbrev=0'], {
			encoding: 'utf8',
		}).trim()
		const match = /^v?(\d+\.\d+\.\d+)$/.exec(tag)
		return match?.[1] ?? null
	} catch {
		return null
	}
}

async function npmHasVersion(name: string, version: string) {
	const url = `https://registry.npmjs.org/${name.replace('/', '%2F')}/${version}`
	const response = await fetch(url, {
		headers: { accept: 'application/json' },
	})
	return response.ok
}

async function unpublishedProjects({
	projects,
	graph,
	version,
}: {
	projects: string[]
	graph: ProjectGraph
	version: string
}) {
	const missing: string[] = []
	for (const project of projects) {
		const projectNode = requireProjectNode(graph, project)
		const packageJson = await fs.readJson(
			path.join(workspaceRoot, projectNode.data.root, 'package.json'),
		)
		if (!(await npmHasVersion(packageJson.name, version))) {
			missing.push(project)
		}
	}
	return missing
}

async function rewriteFileDeps({
	projects,
	graph,
	publishDir,
	projectsVersionData,
	workspaceVersion,
}: {
	projects: string[]
	graph: ProjectGraph
	publishDir: string
	projectsVersionData: VersionData
	workspaceVersion: string | null
}) {
	for (const project of projects) {
		const projectNode = requireProjectNode(graph, project)
		const packageJsonPath = path.join(
			publishDir,
			projectNode.data.root,
			'package.json',
		)
		const packageJson = await fs.readJson(packageJsonPath)
		packageJson.dependencies = packageJson.dependencies ?? {}
		for (const [dependency, version] of Object.entries(
			packageJson.dependencies,
		)) {
			if (typeof version !== 'string') continue
			if (!version.startsWith('file:')) continue
			const depVersionData = projectsVersionData[dependency]
			if (!depVersionData) continue

			if (depVersionData.newVersion) {
				packageJson.dependencies[dependency] = `^${depVersionData.newVersion}`
			} else if (depVersionData.currentVersion) {
				packageJson.dependencies[dependency] =
					`^${depVersionData.currentVersion}`
			} else {
				packageJson.dependencies[dependency] = `^${workspaceVersion}`
			}
		}
		await fs.writeJson(packageJsonPath, packageJson, { spaces: 2 })
	}
}

function npmPublish(
	publishPath: string,
	{ provenance }: { provenance: boolean },
) {
	return spawnSync(
		'npm',
		['publish', '--access', 'public', '--ignore-scripts'],
		{
			cwd: publishPath,
			env: {
				...process.env,
				NPM_CONFIG_PROVENANCE: provenance ? 'true' : 'false',
			},
			stdio: 'inherit',
		},
	)
}

async function publishProjects({
	projects,
	graph,
	publishDir,
	dryRun,
	verbose,
}: {
	projects?: string[]
	graph: ProjectGraph
	publishDir: string
	dryRun: boolean
	verbose: boolean
}) {
	// Nx will not publish a subset of a fixed release group, so missing
	// packages from a partial release are published with npm directly.
	if (projects) {
		if (dryRun) {
			console.log(`Dry run: would publish ${projects.join(', ')}`)
			return
		}
		for (const project of projects) {
			const projectNode = requireProjectNode(graph, project)
			const publishPath = path.join(publishDir, projectNode.data.root)
			const packageJson = await fs.readJson(
				path.join(publishPath, 'package.json'),
			)
			console.log(`Publishing ${packageJson.name}@${packageJson.version}...`)
			const first = npmPublish(publishPath, { provenance: true })
			if (first.status === 0) continue
			if (await npmHasVersion(packageJson.name, packageJson.version)) {
				console.log(
					`${packageJson.name}@${packageJson.version} is already on npm; treating as success`,
				)
				continue
			}
			console.log(`Retrying ${project} without npm provenance...`)
			const retry = npmPublish(publishPath, { provenance: false })
			if (retry.status === 0) continue
			if (await npmHasVersion(packageJson.name, packageJson.version)) {
				console.log(
					`${packageJson.name}@${packageJson.version} is now on npm; treating as success`,
				)
				continue
			}
			process.exit(1)
		}
		return
	}

	const publishProjectsResult = await releasePublish({
		dryRun,
		verbose,
	})

	const failed = Object.entries(publishProjectsResult).filter(
		([, result]) => result.code !== 0,
	)
	if (failed.length === 0) return

	for (const [project, publishProjectResult] of failed) {
		console.error(`Error publishing ${project}: ${publishProjectResult.code}`)
	}

	// A sigstore 409 ("equivalent entry already exists in the transparency
	// log") can block a provenance retry of the same artifact after a
	// partial monorepo release. Retry just the failures without provenance.
	if (dryRun) {
		process.exit(1)
	}

	for (const [project] of failed) {
		const projectNode = requireProjectNode(graph, project)
		const publishPath = path.join(publishDir, projectNode.data.root)
		const packageJson = await fs.readJson(
			path.join(publishPath, 'package.json'),
		)
		if (await npmHasVersion(packageJson.name, packageJson.version)) {
			console.log(
				`${packageJson.name}@${packageJson.version} is already on npm; treating as success`,
			)
			continue
		}

		console.log(`Retrying ${project} without npm provenance...`)
		const retry = spawnSync(
			'npm',
			['publish', '--access', 'public', '--ignore-scripts'],
			{
				cwd: publishPath,
				env: { ...process.env, NPM_CONFIG_PROVENANCE: 'false' },
				stdio: 'inherit',
			},
		)
		if (retry.status === 0) continue
		if (await npmHasVersion(packageJson.name, packageJson.version)) {
			console.log(
				`${packageJson.name}@${packageJson.version} is now on npm; treating as success`,
			)
			continue
		}
		process.exit(1)
	}
}

async function go() {
	try {
		const options = await yargs(process.argv)
			.version(false) // don't use the default meaning of version in yargs
			.option('version', {
				description:
					'Explicit version specifier to use, if overriding conventional commits',
				type: 'string',
			})
			.option('dryRun', {
				alias: 'd',
				description:
					'Whether or not to perform a dry-run of the release process, defaults to true',
				type: 'boolean',
				default: true,
			})
			.option('verbose', {
				description:
					'Whether or not to enable verbose logging, defaults to false',
				type: 'boolean',
				default: false,
			})
			.parseAsync()

		// get the projects from the nx.json in the parent directory
		const nxJsonPath = path.join(workspaceRoot, 'nx.json')
		const nxJson = await fs.readJSON(nxJsonPath)
		const graph = await createProjectGraphAsync()
		const projects = findMatchingProjects(nxJson.release.projects, graph.nodes)
		const publishDir = path.join(workspaceRoot, 'publish')

		await fs.remove(publishDir)

		for (const project of projects) {
			const projectNode = requireProjectNode(graph, project)
			const srcPath = path.join(workspaceRoot, projectNode.data.root)
			const publishPath = path.join(publishDir, projectNode.data.root)

			const packageJsonPath = path.join(srcPath, 'package.json')
			const packageJson = await fs.readJson(packageJsonPath)
			const hasBundleDependencies = packageJson.bundleDependencies?.length > 0
			const filesToCopy = [
				...(packageJson.files ?? []),
				'README.md',
				'package.json',
				hasBundleDependencies ? 'node_modules' : null,
			].filter(Boolean)

			await Promise.all(
				filesToCopy.map(async (file: string) => {
					const sourcePath = path.join(srcPath, file)
					const destinationPath = path.join(publishPath, file)
					if (await fs.pathExists(sourcePath)) {
						await fs.copy(sourcePath, destinationPath)
					}
				}),
			)

			if (hasBundleDependencies) {
				const exclude = [
					`${path.sep}.bin${path.sep}`,
					`${path.sep}.vite${path.sep}`,
					`${path.sep}.cache${path.sep}`,
				]

				await fs.copy(
					path.join(workspaceRoot, 'node_modules'),
					path.join(publishPath, 'node_modules'),
					{
						overwrite: false,
						dereference: false,
						filter: (srcPath: string) =>
							!exclude.some((e) => srcPath.includes(e)),
					},
				)
			}
		}

		const { workspaceVersion, projectsVersionData } = await releaseVersion({
			gitCommit: false,
			stageChanges: false,
			gitTag: false,
			specifier: options.version,
			dryRun: options.dryRun,
			verbose: options.verbose,
		})

		await rewriteFileDeps({
			projects,
			graph,
			publishDir,
			projectsVersionData,
			workspaceVersion,
		})

		if (workspaceVersion === null) {
			// Finish a partial release at the current tag (for example when
			// one package in a fixed group failed after others had published).
			const existingVersion = latestTaggedVersion()
			if (!existingVersion) {
				console.log('No relevant changes detected, skipping release process.')
				process.exit(0)
			}

			const missing = await unpublishedProjects({
				projects,
				graph,
				version: existingVersion,
			})
			if (missing.length === 0) {
				console.log(
					`No relevant changes, and all packages are already published at ${existingVersion}.`,
				)
				process.exit(0)
			}

			console.log(
				`No new version. Publishing missing packages at ${existingVersion}: ${missing.join(', ')}`,
			)

			const forced = await releaseVersion({
				gitCommit: false,
				stageChanges: false,
				gitTag: false,
				specifier: existingVersion,
				dryRun: options.dryRun,
				verbose: options.verbose,
			})
			await rewriteFileDeps({
				projects,
				graph,
				publishDir,
				projectsVersionData: forced.projectsVersionData,
				workspaceVersion: existingVersion,
			})

			await publishProjects({
				projects: missing,
				graph,
				publishDir,
				dryRun: options.dryRun,
				verbose: options.verbose,
			})
			process.exit(0)
		} else {
			if (process.env.CI || options.dryRun) {
				await releaseChangelog({
					gitCommit: false,
					stageChanges: false,
					gitTag: false,
					versionData: projectsVersionData,
					version: workspaceVersion,
					dryRun: options.dryRun,
					verbose: options.verbose,
				})
			}

			await publishProjects({
				graph,
				publishDir,
				dryRun: options.dryRun,
				verbose: options.verbose,
			})
			process.exit(0)
		}
	} catch (err) {
		if (err instanceof Error && /nx cloud/i.test(err.message)) {
			console.log(
				'Nx Cloud failed, retrying without cloud...',
				err.message.replace(/nx cloud/i, ''),
			)
			process.env.NX_NO_CLOUD = 'true'
			return go()
		}
		console.error(err)
		process.exit(1)
	}
}

await go()
