// A 640x480 video: the biscuit barcode for 2 s, then nothing for 2 s, over and over.
import { writeBarcode } from 'zxing-wasm/writer'
import { createWriteStream } from 'node:fs'
export async function cameraVideo(path) {
const r = await writeBarcode('4006381333931', { format: 'EAN13', scale: 3 })
if (r.error) throw new Error(r.error)
const { data, width, height } = r.symbol
const W = 640, H = 480
const blank = Buffer.alloc(W * H, 200), code = Buffer.from(blank)
// symbol may be one row high; stretch it to 160 rows and 4x wide
const k = Math.floor(440 / width), x0 = (W - k * width) >> 1
for (let y = 100; y < 380; y++) for (let x = x0 - 40; x < x0 + k * width + 40; x++) code[y * W + x] = 235
for (let y = 150; y < 330; y++) for (let x = 0; x < width * k; x++) code[y * W + x0 + x] = data[(height >> 1) * width + Math.floor(x / k)] < 128 ? 20 : 235
const uv = Buffer.alloc((W * H) / 2, 128)
const f = createWriteStream(path)
f.write(`YUV4MPEG2 W${W} H${H} F10:1 Ip A1:1 C420jpeg\n`)
for (let i = 0; i < 40; i++) { f.write('FRAME\n'); f.write(i < 20 ? code : blank); f.write(uv) }
await new Promise(done => f.end(done))
return path
}
