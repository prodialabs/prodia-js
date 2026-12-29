import { assert, assertEquals, assertRejects } from "jsr:@std/assert";
import {
	createProdia,
	type CreateProdiaOptions,
	ProdiaBadResponseError,
	ProdiaCapacityError,
} from "../v2/index.ts";

// These run against a local server, so they don't need a PRODIA_TOKEN.
const run = async (
	respond: (request: number) => Response,
	options: Partial<CreateProdiaOptions>,
	// deno-lint-ignore no-explicit-any
	ErrorClass: new (...args: any[]) => Error,
) => {
	let requests = 0;
	let lastResponseAt = 0;

	const server = Deno.serve(
		{ port: 0, hostname: "127.0.0.1", onListen: () => {} },
		async (request) => {
			await request.arrayBuffer();
			lastResponseAt = performance.now();
			return respond(++requests);
		},
	);

	try {
		const client = createProdia({
			token: "test",
			baseUrl: `http://127.0.0.1:${server.addr.port}`,
			...options,
		});

		await assertRejects(
			() => client.job({ type: "inference.ping.v1" }),
			ErrorClass,
		);

		return { requests, waited: performance.now() - lastResponseAt };
	} finally {
		await server.shutdown();
	}
};

const busy = () =>
	new Response(null, { status: 429, headers: { "Retry-After": "1" } });

await Deno.test("Retry: maxRetries 0 throws without waiting for Retry-After", {
	sanitizeResources: false,
}, async () => {
	const { requests, waited } = await run(
		busy,
		{ maxRetries: 0 },
		ProdiaCapacityError,
	);

	assertEquals(requests, 1);
	assert(waited < 500, `waited ${waited}ms after the last response`);
});

await Deno.test("Retry: Retry-After is still honored between attempts", {
	sanitizeResources: false,
}, async () => {
	const start = performance.now();
	const { requests, waited } = await run(
		busy,
		{ maxRetries: 1 },
		ProdiaCapacityError,
	);

	assertEquals(requests, 2);
	assert(performance.now() - start >= 1000, "should wait before retrying");
	assert(waited < 500, `waited ${waited}ms after the last response`);
});

for (const status of [400, 401, 403]) {
	await Deno.test(`Retry: ${status} throws without waiting`, {
		sanitizeResources: false,
	}, async () => {
		const { requests, waited } = await run(
			() => new Response("no", { status }),
			{},
			ProdiaBadResponseError,
		);

		assertEquals(requests, 1);
		assert(waited < 500, `waited ${waited}ms after the last response`);
	});
}

await Deno.test(
	"Retry: 5xx is retried up to maxErrors, then throws without waiting",
	{ sanitizeResources: false },
	async () => {
		const { requests, waited } = await run(
			() => new Response("boom", { status: 500 }),
			{ maxErrors: 1 },
			ProdiaBadResponseError,
		);

		assertEquals(requests, 2);
		assert(waited < 500, `waited ${waited}ms after the last response`);
	},
);
