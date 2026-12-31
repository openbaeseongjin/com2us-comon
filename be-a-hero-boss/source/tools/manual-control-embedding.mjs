import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { createGunzip } from 'node:zlib';
import { ContentPolicyInference } from '../src/sim/policy/content-policy.js';
import { SpatialEncoder } from '../src/sim/policy/spatial-encoder.js';

const sha = (data) => createHash('sha256').update(data).digest('hex');

/** Offline frozen encoder probe. No new actions or policy execution. */
class ManualControlEmbedding {
    constructor(model) {
        assert.equal(model.schema, 'content-controller-1');
        assert.ok(!model.quantized && Boolean(model.global) === Boolean(model.local));
        this.policy = new ContentPolicyInference(model.policy);
        this.hidden = new Float32Array(this.policy.hiddenSize);
        this.global = model.global ? SpatialEncoder.from(model.global) : null;
        this.local = model.local ? SpatialEncoder.from(model.local) : null;
        this.workspaces = this.global ? [this.global.createWorkspace(), this.local.createWorkspace()] : [];
    }

    spatial(raster, encoder, workspace) {
        const cells = Float32Array.from(Buffer.from(raster.quarters, 'base64'), (v) => v / 4);
        return encoder.forward({ cells, mask: Uint8Array.from(raster.mask) }, workspace).context;
    }

    encode(row) {
        const obs = row.observation;
        const spatial = new Float32Array(this.policy.schema.spatialFeatureIds.length);
        if (this.global) {
            const g = this.spatial(row.global, this.global, this.workspaces[0]);
            const l = this.spatial(row.local, this.local, this.workspaces[1]);
            assert.equal(g.length + l.length, spatial.length);
            spatial.set(g);
            spatial.set(l, g.length);
        }
        const ctx = this.policy.forward(
            {
                self: Float32Array.from(obs.self),
                tokens: Float32Array.from(obs.tokens),
                mask: Uint8Array.from(obs.mask),
                keys: obs.keys,
                links: Int32Array.from(obs.links),
                spatial,
            },
            this.hidden,
        );
        this.hidden = ctx.nextHidden;
        assert.ok(this.hidden.every(Number.isFinite));
        return [...this.hidden];
    }

    static async extract(modelFile, projection, output, selection = 'single-input') {
        const modelBytes = readFileSync(modelFile);
        const modelSha256 = sha(modelBytes);
        const embed = new this(JSON.parse(modelBytes));
        const rows = [];
        let header,
            footer,
            tick = 0;
        const input = createReadStream(projection).pipe(createGunzip());
        for await (const line of createInterface({ input, crlfDelay: Infinity })) {
            const row = JSON.parse(line);
            if (!header) {
                assert.equal(row.schema, 'bearo-manual-projection-v1');
                assert.equal(row.modelSha256, modelSha256);
                header = row;
                continue;
            }
            assert.ok(!footer);
            if (row.type === 'footer') {
                assert.equal(row.ticks, tick);
                footer = row;
                continue;
            }
            assert.equal(row.tick, ++tick);
            // Recurrent context is carried through every observed tick. Only
            // exactly accepted single packets become potential labels later.
            const hidden = embed.encode(row);
            if (
                selection === 'all-phases' ||
                (row.phase === 'field' && (selection === 'all-field' || row.controls?.singleInput))
            ) {
                rows.push({ tick, hidden });
            }
        }
        assert.ok(header && footer && tick > 0);
        const result = {
            schema: 'bearo-manual-control-embedding-v1',
            selection,
            modelSha256,
            projectionSha256: sha(readFileSync(projection)),
            rawSha256: footer.rawSha256,
            matchId: header.demonstration.matchId,
            seed: header.demonstration.seed,
            ticks: tick,
            rows,
        };
        writeFileSync(output, JSON.stringify(result), { flag: 'wx' });
        console.log(JSON.stringify({ matchId: result.matchId, ticks: tick, candidates: rows.length }));
    }
}

const [, , model, projection, output, option] = process.argv;
if (!model || !projection || !output || (option && !['--all-field', '--all-phases'].includes(option))) {
    throw new Error('Usage: node tools/manual-control-embedding.mjs model.json projection.jsonl.gz embedding.json');
}
await ManualControlEmbedding.extract(model, projection, output, option?.slice(2) ?? 'single-input');
