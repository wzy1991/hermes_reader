import { afterEach, describe, expect, it, vi } from 'vitest'
import { extractPageImages, mergePageContent, joinPages } from '@/reader/flow/pdfDoc'
import { assembleDoc } from '@/reader/flow/flowDoc'

describe('PDF 图片提取与混排 (extractPageImages & merge)', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('正确提取页面中的插图并计算边界框与 Canvas 剪裁', async () => {
    // 构造模拟的 Canvas 环境
    const drawnBoxes: any[] = []
    const fakeCropCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn().mockReturnValue({
        drawImage: vi.fn((canvas, sx, sy, sw, sh, dx, dy, dw, dh) => {
          drawnBoxes.push({ sx, sy, sw, sh, dx, dy, dw, dh })
        }),
      }),
      toDataURL: vi.fn().mockReturnValue('data:image/webp;base64,mocked_image_data'),
    }

    const fakePageCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn().mockReturnValue({}),
    }

    let canvasCount = 0
    vi.stubGlobal('document', {
      createElement: vi.fn((tag: string) => {
        if (tag === 'canvas') {
          canvasCount++
          return canvasCount === 1 ? fakePageCanvas : fakeCropCanvas
        }
        return {}
      }),
    })

    // PDF 视口高 800，宽 600
    const vp = {
      width: 600,
      height: 800,
      convertToViewportPoint: (x: number, y: number) => [x, 800 - y],
    }

    // 模拟 PDF 包含一个位于 x=50, y=300 (PDF原点从底起算) 的插图，宽 200, 高 150
    const mockPage = {
      getOperatorList: async () => ({
        fnArray: [
          10, // OPS.save
          12, // OPS.transform
          85, // OPS.paintImageXObject
          11, // OPS.restore
        ],
        argsArray: [
          [],
          [200, 0, 0, 150, 50, 300], // ctm: [w, 0, 0, h, x, y]
          ['img_1'],
          [],
        ],
      }),
      render: vi.fn().mockReturnValue({
        promise: Promise.resolve(),
      }),
    }

    const images = await extractPageImages(mockPage, vp, 5)

    expect(mockPage.render).toHaveBeenCalled()
    expect(images.length).toBe(1)
    expect(images[0]!.src).toBe('data:image/webp;base64,mocked_image_data')
    expect(images[0]!.width).toBe(200)
    expect(images[0]!.height).toBe(150)
    // topY = 800 - (300 + 150) = 350
    expect(images[0]!.y).toBe(350)
  })

  it('自动过滤小于 24x24 面积的装饰性小图标或 1x1 占位图', async () => {
    vi.stubGlobal('document', {
      createElement: vi.fn().mockReturnValue({
        getContext: vi.fn().mockReturnValue({}),
        toDataURL: vi.fn(),
      }),
    })

    const vp = {
      width: 600,
      height: 800,
      convertToViewportPoint: (x: number, y: number) => [x, 800 - y],
    }

    const mockPage = {
      getOperatorList: async () => ({
        fnArray: [12, 85], // transform, paintImageXObject
        argsArray: [
          [10, 0, 0, 10, 50, 300], // 10x10 小图标，面积 100 < 1200
          ['tiny_icon'],
        ],
      }),
      render: vi.fn().mockReturnValue({
        promise: Promise.resolve(),
      }),
    }

    const images = await extractPageImages(mockPage, vp, 10)
    // 小图标被过滤，页面无需 render
    expect(images).toEqual([])
    expect(mockPage.render).not.toHaveBeenCalled()
  })

  it('智能合并扫描件的上下切片图像', async () => {
    let canvasCount = 0
    vi.stubGlobal('document', {
      createElement: vi.fn((tag: string) => {
        if (tag === 'canvas') {
          canvasCount++
          return {
            width: 0,
            height: 0,
            getContext: vi.fn().mockReturnValue({
              drawImage: vi.fn(),
            }),
            toDataURL: vi.fn().mockReturnValue('data:image/webp;base64,merged_slice'),
          }
        }
        return {}
      }),
    })

    const vp = {
      width: 600,
      height: 800,
      convertToViewportPoint: (x: number, y: number) => [x, 800 - y],
    }

    // 两个切片，上下紧邻：切片1在上面，切片2在下面
    // 切片1: y: 400..500 (vp Y: 300..400)
    // 切片2: y: 300..400 (vp Y: 400..500)
    const mockPage = {
      getOperatorList: async () => ({
        fnArray: [10, 12, 85, 11, 10, 12, 85, 11],
        argsArray: [
          [],
          [300, 0, 0, 100, 50, 400], // slice 1 (top slice)
          ['img_slice_1'],
          [],
          [],
          [300, 0, 0, 100, 50, 300], // slice 2 (bottom slice)
          ['img_slice_2'],
          [],
        ],
      }),
      render: vi.fn().mockReturnValue({
        promise: Promise.resolve(),
      }),
    }

    const images = await extractPageImages(mockPage, vp, 2)
    // 两个紧邻切片应被合并为一个高度 200 的完整图像
    expect(images.length).toBe(1)
    expect(images[0]!.width).toBe(300)
    expect(images[0]!.height).toBe(200)
  })

  it('纯扫描页（无文字项）作为整页高质量插图提取', async () => {
    let canvasCount = 0
    vi.stubGlobal('document', {
      createElement: vi.fn((tag: string) => {
        canvasCount++
        return {
          width: 0,
          height: 0,
          getContext: vi.fn().mockReturnValue({
            drawImage: vi.fn(),
          }),
          toDataURL: vi.fn().mockReturnValue('data:image/webp;base64,fullpage_scan'),
        }
      }),
    })

    const vp = {
      width: 600,
      height: 800,
      convertToViewportPoint: (x: number, y: number) => [x, 800 - y],
    }

    const mockPage = {
      getOperatorList: async () => ({
        // 有绘图操作符但非标准 paintImageXObject（如特殊着色/矢量绘制）
        fnArray: [1, 2, 3, 4, 5, 6, 7],
        argsArray: [[], [], [], [], [], [], []],
      }),
      render: vi.fn().mockReturnValue({
        promise: Promise.resolve(),
      }),
    }

    const images = await extractPageImages(mockPage, vp, 0)
    expect(images.length).toBe(1)
    expect(images[0]!.width).toBe(600)
    expect(images[0]!.height).toBe(800)
  })

  it('joinPages 跨页段落合并时严格隔离图片段落', () => {
    const page1 = [
      { text: '这是一段未完结的话，' },
      { text: '', image: { src: 'data:img1', width: 200, height: 100 } },
    ]
    const page2 = [
      { text: '这里是接续的话。' },
    ]
    const { parts } = joinPages([page1, page2])
    expect(parts.length).toBe(3)
    expect(parts[0]!.text).toBe('这是一段未完结的话，')
    expect(parts[1]!.image?.src).toBe('data:img1')
    expect(parts[2]!.text).toBe('这里是接续的话。')
  })
})
