import {
	createRequestHandler,
	isRouteErrorResponse,
	type ServerBuild,
	UNSAFE_ErrorResponseImpl as ErrorResponseImpl,
} from 'react-router'
import { expect, test } from 'vitest'
import {
	isFormContentType,
	isUndiciFormDataContentTypeError,
	requireFormContentType,
} from '../app/utils/form-request.ts'
import { isClientErrorResponse } from '../app/utils/route-errors.ts'

// Runs requests through the real React Router request handler and records
// what it passes to the server entry handleError hook, so these tests break if
// a React Router upgrade changes the value handleError receives.
function createReportingHandler(routes: ServerBuild['routes']) {
	const reported: Array<unknown> = []
	const build: ServerBuild = {
		entry: {
			module: {
				default: (_request, responseStatusCode) =>
					new Response(null, { status: responseStatusCode }),
				handleError: (error) => {
					reported.push(error)
				},
			},
		},
		routes,
		assets: {
			entry: { imports: [], module: '' },
			routes: {},
			url: '',
			version: '',
		},
		publicPath: '/',
		assetsBuildDirectory: '',
		future: {
			v8_passThroughRequests: false,
			v8_trailingSlashAwareDataRequests: false,
			v8_middleware: false,
		},
		ssr: true,
		isSpaMode: false,
		prerender: [],
		routeDiscovery: { mode: 'lazy', manifestPath: '/__manifest' },
	}
	const handler = createRequestHandler(build, 'production')
	return {
		reported,
		request(path: string, init?: RequestInit) {
			return handler(new Request(`http://localhost${path}`, init))
		},
	}
}

const rootRoute: ServerBuild['routes'][string] = {
	id: 'root',
	path: '',
	module: { default: () => null },
}

test('React Router hands handleError its 404 ErrorResponse for an unmatched GET, which counts as a client error', async () => {
	const { reported, request } = createReportingHandler({ root: rootRoute })

	const response = await request('/not-a-route')

	expect(response.status).toBe(404)
	expect(reported).toHaveLength(1)
	const [error] = reported
	expect(isRouteErrorResponse(error)).toBe(true)
	expect(error).toMatchObject({
		status: 404,
		error: { message: 'No route matches URL "/not-a-route"' },
	})
	expect(isClientErrorResponse(error)).toBe(true)
})

test('a U+2028 in the path misses even a splat route and 404s as a client error (aha: EPICSHOP-JN scanner probe)', async () => {
	// The splat matcher uses `.`, which does not match line terminators such as
	// U+2028, so ASP.NET injection probes fall through to React Router's 404.
	const { reported, request } = createReportingHandler({
		root: rootRoute,
		splat: {
			id: 'splat',
			parentId: 'root',
			path: '*',
			module: { default: () => null, loader: () => null },
		},
	})

	const response = await request('/(X(A))/probe:%E2%80%9D,1)%E2%80%A8%23If')

	expect(response.status).toBe(404)
	expect(reported).toHaveLength(1)
	expect(isClientErrorResponse(reported[0])).toBe(true)
})

test('React Router hands handleError its 405 ErrorResponse for a POST to a route with no action, which counts as a client error', async () => {
	const { reported, request } = createReportingHandler({ root: rootRoute })

	const response = await request('/', { method: 'POST' })

	expect(response.status).toBe(405)
	expect(reported).toHaveLength(1)
	const [error] = reported
	expect(isRouteErrorResponse(error)).toBe(true)
	expect(error).toMatchObject({ status: 405 })
	expect(isClientErrorResponse(error)).toBe(true)
})

test('a loader that throws still reaches handleError as a server error', async () => {
	const { reported, request } = createReportingHandler({
		root: {
			...rootRoute,
			module: {
				default: () => null,
				loader: () => {
					throw new Error('boom')
				},
			},
		},
	})

	const response = await request('/')

	expect(response.status).toBe(500)
	expect(reported).toHaveLength(1)
	expect(reported[0]).toBeInstanceOf(Error)
	expect(isClientErrorResponse(reported[0])).toBe(false)
})

test('treats a 405 route error response as a client error (react-router answers it with a 405, so it is not a server fault)', () => {
	const error = new ErrorResponseImpl(
		405,
		'Method Not Allowed',
		new Error(
			'You made a POST request to "/" but did not provide an `action` for route "root", so there is no way to handle the request.',
		),
		true,
	)

	expect(isRouteErrorResponse(error)).toBe(true)
	expect(isClientErrorResponse(error)).toBe(true)
})

test('treats a 404 route error response as a client error (react-router answers it with a 404, so it is not a server fault)', () => {
	const error = new ErrorResponseImpl(
		404,
		'Not Found',
		new Error('No route matches URL "/.env%0d%0a"'),
		true,
	)

	expect(isRouteErrorResponse(error)).toBe(true)
	expect(isClientErrorResponse(error)).toBe(true)
})

test('treats a 400 route error response as a client error (react-router answers it with a 400, so it is not a server fault)', () => {
	const error = new ErrorResponseImpl(
		400,
		'Bad Request',
		new Error(
			'You made a GET request to "/resource" but did not provide a `loader` for route "resource", so there is no way to handle the request.',
		),
		true,
	)

	expect(isRouteErrorResponse(error)).toBe(true)
	expect(isClientErrorResponse(error)).toBe(true)
})

test('does not treat a 500 route error response as a client error (server faults must keep reporting)', () => {
	const error = new ErrorResponseImpl(
		500,
		'Internal Server Error',
		new Error('boom'),
		true,
	)

	expect(isRouteErrorResponse(error)).toBe(true)
	expect(isClientErrorResponse(error)).toBe(false)
})

test('does not treat an unrelated plain Error as a client error response', () => {
	expect(isClientErrorResponse(new Error('boom'))).toBe(false)
})

test('treats React Router CSRF Error("Bad Request") as a client error (aha)', () => {
	// singleFetchAction catches the descriptive origin-mismatch error and
	// reports this bare message through handleError while returning HTTP 400.
	expect(isClientErrorResponse(new Error('Bad Request'))).toBe(true)
})

test('treats React Router document-request CSRF abort Errors as client errors (aha)', () => {
	// handleDocumentRequest passes the descriptive throwIfPotentialCSRFAttack
	// Error into handleError before returning HTTP 400 (EPICSHOP-HB).
	expect(
		isClientErrorResponse(
			new Error('`origin` header is not a valid URL. Aborting the action.'),
		),
	).toBe(true)
	expect(
		isClientErrorResponse(
			new Error(
				'host header does not match `origin` header from a forwarded action request. Aborting the action.',
			),
		),
	).toBe(true)
	expect(
		isClientErrorResponse(
			new Error(
				'x-forwarded-host header does not match `origin` header from a forwarded action request. Aborting the action.',
			),
		),
	).toBe(true)
	expect(
		isClientErrorResponse(
			new Error(
				'`x-forwarded-host` or `host` headers are not provided. One of these is needed to compare the `origin` header from a forwarded action request. Aborting the action.',
			),
		),
	).toBe(true)
})

test('does not treat unrelated Aborting-the-action text as a client CSRF error', () => {
	expect(
		isClientErrorResponse(
			new Error('Something went wrong. Aborting the action.'),
		),
	).toBe(false)
})

test('does not treat null or undefined as a client error response', () => {
	expect(isClientErrorResponse(null)).toBe(false)
	expect(isClientErrorResponse(undefined)).toBe(false)
})

test('treats undici formData Content-Type TypeError as a client error (aha)', () => {
	// POST /theme with Content-Type: application/json made request.formData()
	// throw this exact undici message into handleError (EPICSHOP-J3).
	const error = new TypeError(
		'Content-Type was not one of "multipart/form-data" or "application/x-www-form-urlencoded".',
	)
	expect(isUndiciFormDataContentTypeError(error)).toBe(true)
	expect(isClientErrorResponse(error)).toBe(true)
	expect(
		isClientErrorResponse(
			new Error(
				'Content-Type was not one of "multipart/form-data" or "application/x-www-form-urlencoded".',
			),
		),
	).toBe(true)
})

test('does not treat unrelated TypeErrors as formData Content-Type client errors', () => {
	expect(
		isClientErrorResponse(new TypeError('Cannot read properties of null')),
	).toBe(false)
	expect(
		isUndiciFormDataContentTypeError(new TypeError('Content-Type is wrong')),
	).toBe(false)
})

test('isFormContentType accepts urlencoded and multipart with charset/boundary params', () => {
	expect(
		isFormContentType(
			new Request('https://example.com/theme', {
				method: 'POST',
				headers: {
					'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
				},
			}),
		),
	).toBe(true)
	expect(
		isFormContentType(
			new Request('https://example.com/theme', {
				method: 'POST',
				headers: {
					'Content-Type':
						'multipart/form-data; boundary=----WebKitFormBoundary',
				},
			}),
		),
	).toBe(true)
	expect(
		isFormContentType(
			new Request('https://example.com/theme', {
				method: 'POST',
				headers: { 'Content-Type': 'APPLICATION/X-WWW-FORM-URLENCODED' },
			}),
		),
	).toBe(true)
})

test('isFormContentType rejects json and missing Content-Type (aha)', () => {
	expect(
		isFormContentType(
			new Request('https://example.com/theme', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
			}),
		),
	).toBe(false)
	expect(
		isFormContentType(
			new Request('https://example.com/theme', { method: 'POST' }),
		),
	).toBe(false)
})

test('requireFormContentType throws data() with status 400 for non-form Content-Type', () => {
	// React Router turns thrown data() into an ErrorResponse in the action
	// pipeline; outside that context we assert the DataWithResponseInit shape.
	const request = new Request('https://example.com/theme', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
	})
	const thrown = (() => {
		try {
			requireFormContentType(request)
			return undefined
		} catch (error) {
			return error
		}
	})()
	expect(thrown).toMatchObject({
		type: 'DataWithResponseInit',
		init: { status: 400 },
	})
	expect(
		isClientErrorResponse(
			new ErrorResponseImpl(400, 'Bad Request', thrown, true),
		),
	).toBe(true)
})

test('requireFormContentType allows legitimate form Content-Type', () => {
	expect(() =>
		requireFormContentType(
			new Request('https://example.com/theme', {
				method: 'POST',
				headers: {
					'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
				},
			}),
		),
	).not.toThrow()
})
