import assert from 'node:assert/strict'
import { createServer } from 'vite'

const server = await createServer({
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
})

try {
  const { aggregateTshirtQty, tshirtStockDeltas } = await server.ssrLoadModule('/src/lib/tshirtQty.ts')

  function shirt(partial) {
    return {
      orderType: 'tshirt',
      tshirtItem: {
        designImages: [],
        shirtType: '면',
        shirtTypeOther: '',
        color: '화이트',
        colorOther: '',
        sizes: {},
        kidsSizes: [],
        deductStock: true,
        ...partial,
      },
    }
  }

  assert.equal(aggregateTshirtQty([]).size, 0)

  const two = [shirt({ sizes: { M: 2 } })]
  assert.equal(aggregateTshirtQty(two).get('cotton|white|M'), 2)

  const created = tshirtStockDeltas([], two)
  assert.deepEqual(created.map(job => [job.key, job.delta]), [['cotton|white|M', -2]])

  const raised = tshirtStockDeltas(two, [shirt({ sizes: { M: 5 } })])
  assert.deepEqual(raised.map(job => [job.key, job.delta]), [['cotton|white|M', -3]])

  const lowered = tshirtStockDeltas([shirt({ sizes: { M: 5 } })], [shirt({ sizes: { M: 3 } })])
  assert.deepEqual(lowered.map(job => [job.key, job.delta]), [['cotton|white|M', 2]])

  assert.equal(tshirtStockDeltas(two, [shirt({ sizes: { M: 2 } })]).length, 0)

  const recolor = tshirtStockDeltas(two, [shirt({ color: '블랙', sizes: { M: 2 } })])
  assert.deepEqual(
    recolor.map(job => [job.key, job.delta]).sort(),
    [['cotton|black|M', -2], ['cotton|white|M', 2]],
  )

  const restored = tshirtStockDeltas(two, [shirt({ sizes: { M: 2 }, deductStock: false })])
  assert.deepEqual(restored.map(job => [job.key, job.delta]), [['cotton|white|M', 2]])

  const deducted = tshirtStockDeltas([shirt({ sizes: { M: 2 }, deductStock: false })], two)
  assert.deepEqual(deducted.map(job => [job.key, job.delta]), [['cotton|white|M', -2]])

  const performance = aggregateTshirtQty([shirt({ shirtType: '기능성', sizes: { XS: 1, XL: 2, '2XL': 3, '3XL': 4 } })])
  assert.equal(performance.get('performance|white|SS'), 1)
  assert.equal(performance.get('performance|white|LL'), 2)
  assert.equal(performance.get('performance|white|3L'), 3)
  assert.equal(performance.get('performance|white|4L'), 4)

  const kids = aggregateTshirtQty([shirt({ sizes: { 120: 1 }, kidsSizes: [{ size: '120', quantity: 4 }, { size: '160', quantity: 2 }] })])
  assert.equal(kids.get('cotton|white|120'), 1)
  assert.equal(kids.get('cotton|white|160'), 2)

  console.log('tshirt stock delta rules ok')
} finally {
  await server.close()
}
