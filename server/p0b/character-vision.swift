/**
 * P0-C3 · 本地人物视觉观测器（macOS Vision）。
 *
 * 这不是人物身份识别器，也不调用任何云端 API / 语义模型。
 * 只从真实关键帧中读取：
 * - Vision 人体矩形（VNDetectHumanRectanglesRequest）
 * - Vision 人脸矩形（VNDetectFaceRectanglesRequest）
 * - 人体/人脸裁剪区域的确定性颜色直方图与均值 RGB
 *
 * 输出中的 FACE 只表示“画面里有脸”，不表示姓名、角色、关系或身份。
 * 若 Vision 请求失败/图像无法解码，逐帧返回错误，不补假框。
 *
 * 调用方式：swift character-vision.swift <input.json>
 * input.json: { "images": [{ "imageId": "S01_mid", "path": "/abs/frame.jpg" }] }
 */

import AppKit
import Foundation
import Vision

struct InputImage: Decodable {
    let imageId: String
    let path: String
}

struct InputDoc: Decodable {
    let images: [InputImage]
}

struct BBox: Encodable {
    let x: Double
    let y: Double
    let width: Double
    let height: Double
}

struct DetectionOut: Encodable {
    let detectionId: String
    let kind: String
    let bbox: BBox
    let confidence: Double
    let faceVisible: Bool
    let faceBox: BBox?
    let faceCaptureQuality: Double?
    let meanRgb: [Int]
    let colorHistogram: [Double]
    let faceFeaturePrintAvailable: Bool
    let bodyFeaturePrintAvailable: Bool
    let source: String
}

struct PairOut: Encodable {
    let a: String
    let b: String
    let faceDistance: Double?
    let bodyDistance: Double?
}

struct ImageOut: Encodable {
    let imageId: String
    let path: String
    let width: Int
    let height: Int
    let status: String
    let error: String?
    let detections: [DetectionOut]
}

struct OutputDoc: Encodable {
    let schemaVersion: String
    let engine: String
    let engineVersion: String
    let available: Bool
    let reason: String?
    let images: [ImageOut]
    let featurePairs: [PairOut]
}

func jsonString(_ value: Any) -> String {
    guard JSONSerialization.isValidJSONObject(value),
          let data = try? JSONSerialization.data(withJSONObject: value, options: []),
          let text = String(data: data, encoding: .utf8) else {
        return "{}"
    }
    return text
}

func emit(_ doc: OutputDoc) {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.withoutEscapingSlashes]
    if let data = try? encoder.encode(doc), let text = String(data: data, encoding: .utf8) {
        print(text)
    } else {
        print("{\"schemaVersion\":\"p0c3.character_vision.v1\",\"engine\":\"macos-vision\",\"available\":false,\"reason\":\"ENCODE_FAILED\",\"images\":[]}")
    }
}

func bboxOut(_ rect: CGRect) -> BBox {
    BBox(
        x: Double(rect.origin.x),
        y: Double(rect.origin.y),
        width: Double(rect.size.width),
        height: Double(rect.size.height)
    )
}

func iou(_ a: CGRect, _ b: CGRect) -> Double {
    let inter = a.intersection(b)
    if inter.isNull || inter.isEmpty { return 0 }
    let interArea = Double(inter.width * inter.height)
    let union = Double(a.width * a.height + b.width * b.height) - interArea
    return union > 0 ? interArea / union : 0
}

func isFaceInsideHuman(_ face: CGRect, _ human: CGRect) -> Bool {
    let cx = face.midX
    let cy = face.midY
    if human.contains(CGPoint(x: cx, y: cy)) { return true }
    return iou(face, human) >= 0.25
}

func uniqueRects(_ rects: [CGRect], threshold: Double = 0.62) -> [CGRect] {
    var kept: [CGRect] = []
    for rect in rects.sorted(by: { $0.width * $0.height > $1.width * $1.height }) {
        if kept.contains(where: { iou($0, rect) >= threshold }) { continue }
        kept.append(rect)
    }
    return kept
}

/// 把 Vision 的归一化坐标（原点左下）裁成像素图。CGImage.cropping 的原点在左上。
func cropVisionRect(_ image: CGImage, _ rect: CGRect) -> CGImage? {
    let w = Double(image.width)
    let h = Double(image.height)
    let x = max(0, min(w - 1, rect.minX * w))
    let top = max(0, min(h - 1, (1.0 - rect.maxY) * h))
    let cw = max(1, min(w - x, rect.width * w))
    let ch = max(1, min(h - top, rect.height * h))
    let pixel = CGRect(x: floor(x), y: floor(top), width: max(1, floor(cw)), height: max(1, floor(ch))).integral
    return image.cropping(to: pixel)
}

struct ColorSummary {
    let meanRgb: [Int]
    let histogram: [Double]
}

/// 4×4×4 RGB 直方图 + 均值。仅表示裁剪区域的颜色分布，不是身份特征。
func colorSummary(_ image: CGImage) -> ColorSummary {
    let width = image.width
    let height = image.height
    guard width > 0, height > 0 else {
        return ColorSummary(meanRgb: [0, 0, 0], histogram: Array(repeating: 0, count: 64))
    }
    var pixels = Array<UInt8>(repeating: 0, count: width * height * 4)
    let colorSpace = CGColorSpaceCreateDeviceRGB()
    let bitmapInfo = CGImageAlphaInfo.premultipliedLast.rawValue
    guard let ctx = CGContext(
        data: &pixels,
        width: width,
        height: height,
        bitsPerComponent: 8,
        bytesPerRow: width * 4,
        space: colorSpace,
        bitmapInfo: bitmapInfo
    ) else {
        return ColorSummary(meanRgb: [0, 0, 0], histogram: Array(repeating: 0, count: 64))
    }
    ctx.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    var hist = Array(repeating: 0.0, count: 64)
    var sumR = 0.0
    var sumG = 0.0
    var sumB = 0.0
    var count = 0.0
    let step = max(1, Int(floor(Double(max(width, height)) / 96.0)))
    var y = 0
    while y < height {
        var x = 0
        while x < width {
            let idx = (y * width + x) * 4
            let r = Int(pixels[idx])
            let g = Int(pixels[idx + 1])
            let b = Int(pixels[idx + 2])
            let a = Int(pixels[idx + 3])
            if a > 16 {
                sumR += Double(r)
                sumG += Double(g)
                sumB += Double(b)
                let bin = (min(3, r / 64) * 16) + (min(3, g / 64) * 4) + min(3, b / 64)
                hist[bin] += 1
                count += 1
            }
            x += step
        }
        y += step
    }
    if count > 0 {
        for i in 0..<64 { hist[i] /= count }
        return ColorSummary(
            meanRgb: [Int(sumR / count), Int(sumG / count), Int(sumB / count)],
            histogram: hist
        )
    }
    return ColorSummary(meanRgb: [0, 0, 0], histogram: Array(repeating: 0, count: 64))
}

func featurePrint(_ image: CGImage) -> VNFeaturePrintObservation? {
    let request = VNGenerateImageFeaturePrintRequest()
    request.imageCropAndScaleOption = .centerCrop
    let handler = VNImageRequestHandler(cgImage: image, options: [:])
    do {
        try handler.perform([request])
        return request.results?.first
    } catch {
        return nil
    }
}

func featureDistance(_ a: VNFeaturePrintObservation?, _ b: VNFeaturePrintObservation?) -> Double? {
    guard let a = a, let b = b else { return nil }
    do {
        var distance: Float = 0
        try a.computeDistance(&distance, to: b)
        return Double(distance)
    } catch {
        return nil
    }
}

var featureStore: [(String, [(String, VNFeaturePrintObservation?)], [(String, VNFeaturePrintObservation?)], Bool)] = []

struct RawDetection {
    let kind: String
    let rect: CGRect
    let confidence: Double
    let faceRect: CGRect?
    let faceQuality: Double?
    let source: String
}

func detectImage(_ input: InputImage) -> ImageOut {
    guard let nsImage = NSImage(contentsOfFile: input.path) else {
        return ImageOut(imageId: input.imageId, path: input.path, width: 0, height: 0,
                        status: "FRAME_DECODE_FAILED", error: "NSImage_DECODE_FAILED", detections: [])
    }
    guard let cgImage = nsImage.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
        return ImageOut(imageId: input.imageId, path: input.path, width: 0, height: 0,
                        status: "FRAME_DECODE_FAILED", error: "CGIMAGE_DECODE_FAILED", detections: [])
    }

    let humanRequest = VNDetectHumanRectanglesRequest()
    humanRequest.upperBodyOnly = false
    let faceRequest = VNDetectFaceRectanglesRequest()
    let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
    do {
        try handler.perform([humanRequest, faceRequest])
    } catch {
        return ImageOut(imageId: input.imageId, path: input.path, width: cgImage.width, height: cgImage.height,
                        status: "VISION_REQUEST_FAILED", error: String(describing: error), detections: [])
    }

    let humanResults: [VNHumanObservation] = humanRequest.results ?? []
    let faceResults: [VNFaceObservation] = faceRequest.results ?? []
    var globalFaceFeatures: [(String, VNFeaturePrintObservation?)] = []
    var globalBodyFeatures: [(String, VNFeaturePrintObservation?)] = []
    let rawHumans = humanResults.map { item -> RawDetection in
        RawDetection(kind: "HUMAN", rect: item.boundingBox, confidence: Double(item.confidence),
                     faceRect: nil, faceQuality: nil, source: "HUMAN_RECTANGLE")
    }
    let rawFaces = faceResults.map { item -> RawDetection in
        RawDetection(kind: "FACE", rect: item.boundingBox, confidence: Double(item.confidence),
                     faceRect: nil,
                     faceQuality: nil,
                     source: "FACE_RECTANGLE")
    }

    let humans = uniqueRects(rawHumans.map { $0.rect }, threshold: 0.62)
        .compactMap { rect in
            rawHumans.filter { $0.rect.equalTo(rect) }.max(by: { $0.confidence < $1.confidence })
        }
    let faces = uniqueRects(rawFaces.map { $0.rect }, threshold: 0.62)
        .compactMap { rect in
            rawFaces.filter { $0.rect.equalTo(rect) }.max(by: { $0.confidence < $1.confidence })
        }

    var assignedFace = Set<Int>()
    var detections: [DetectionOut] = []
    for (_, human) in humans.enumerated() {
        var bestFace: (Int, RawDetection)? = nil
        for (faceIndex, face) in faces.enumerated() {
            if assignedFace.contains(faceIndex) { continue }
            guard isFaceInsideHuman(face.rect, human.rect) else { continue }
            if bestFace == nil || iou(face.rect, human.rect) > iou(bestFace!.1.rect, human.rect) {
                bestFace = (faceIndex, face)
            }
        }
        if let (faceIndex, face) = bestFace {
            assignedFace.insert(faceIndex)
            let crop = cropVisionRect(cgImage, human.rect) ?? cropVisionRect(cgImage, face.rect)
            let colors = crop.map { colorSummary($0) } ?? ColorSummary(meanRgb: [0, 0, 0], histogram: Array(repeating: 0, count: 64))
            detections.append(DetectionOut(
                detectionId: "D\(detections.count + 1)",
                kind: "HUMAN",
                bbox: bboxOut(human.rect),
                confidence: human.confidence,
                faceVisible: true,
                faceBox: bboxOut(face.rect),
                faceCaptureQuality: face.faceQuality,
                meanRgb: colors.meanRgb,
                colorHistogram: colors.histogram,
                faceFeaturePrintAvailable: false,
                bodyFeaturePrintAvailable: false,
                source: "HUMAN_WITH_FACE"
            ))
        } else {
            let crop = cropVisionRect(cgImage, human.rect)
            let colors = crop.map { colorSummary($0) } ?? ColorSummary(meanRgb: [0, 0, 0], histogram: Array(repeating: 0, count: 64))
            detections.append(DetectionOut(
                detectionId: "D\(detections.count + 1)",
                kind: "HUMAN",
                bbox: bboxOut(human.rect),
                confidence: human.confidence,
                faceVisible: false,
                faceBox: nil,
                faceCaptureQuality: nil,
                meanRgb: colors.meanRgb,
                colorHistogram: colors.histogram,
                faceFeaturePrintAvailable: false,
                bodyFeaturePrintAvailable: false,
                source: "HUMAN_RECTANGLE"
            ))
        }
    }

    for (faceIndex, face) in faces.enumerated() {
        if assignedFace.contains(faceIndex) { continue }
        let crop = cropVisionRect(cgImage, face.rect)
        let colors = crop.map { colorSummary($0) } ?? ColorSummary(meanRgb: [0, 0, 0], histogram: Array(repeating: 0, count: 64))
        detections.append(DetectionOut(
            detectionId: "D\(detections.count + 1)",
            kind: "FACE_ONLY",
            bbox: bboxOut(face.rect),
            confidence: face.confidence,
            faceVisible: true,
            faceBox: bboxOut(face.rect),
            faceCaptureQuality: face.faceQuality,
            meanRgb: colors.meanRgb,
            colorHistogram: colors.histogram,
            faceFeaturePrintAvailable: false,
            bodyFeaturePrintAvailable: false,
            source: "FACE_RECTANGLE"
        ))
    }

    // 特征打印只用于候选排序/歧义提示，不是人脸身份识别，也不产生 CONFIRMED。
    var enriched: [DetectionOut] = []
    for detection in detections {
        let globalId = "\(input.imageId):\(detection.detectionId)"
        var faceFeature: VNFeaturePrintObservation? = nil
        var bodyFeature: VNFeaturePrintObservation? = nil
        if let faceBox = detection.faceBox {
            let rect = CGRect(x: faceBox.x, y: faceBox.y, width: faceBox.width, height: faceBox.height)
            if let crop = cropVisionRect(cgImage, rect) { faceFeature = featurePrint(crop) }
        }
        if detection.kind != "FACE_ONLY" {
            let rect = CGRect(x: detection.bbox.x, y: detection.bbox.y, width: detection.bbox.width, height: detection.bbox.height)
            if let crop = cropVisionRect(cgImage, rect) { bodyFeature = featurePrint(crop) }
        }
        globalFaceFeatures.append((globalId, faceFeature))
        globalBodyFeatures.append((globalId, bodyFeature))
        enriched.append(DetectionOut(
            detectionId: detection.detectionId,
            kind: detection.kind,
            bbox: detection.bbox,
            confidence: detection.confidence,
            faceVisible: detection.faceVisible,
            faceBox: detection.faceBox,
            faceCaptureQuality: detection.faceCaptureQuality,
            meanRgb: detection.meanRgb,
            colorHistogram: detection.colorHistogram,
            faceFeaturePrintAvailable: faceFeature != nil,
            bodyFeaturePrintAvailable: bodyFeature != nil,
            source: detection.source
        ))
    }
    // 把本帧特征存入全局，等所有帧完成后统一算候选距离。
    featureStore.append((input.imageId, globalFaceFeatures, globalBodyFeatures, true))
    return ImageOut(
        imageId: input.imageId,
        path: input.path,
        width: cgImage.width,
        height: cgImage.height,
        status: "OK",
        error: nil,
        detections: enriched
    )
}

let args = CommandLine.arguments
guard args.count >= 2 else {
    emit(OutputDoc(schemaVersion: "p0c3.character_vision.v1", engine: "macos-vision",
                   engineVersion: "Vision", available: false, reason: "NO_INPUT", images: [], featurePairs: []))
    exit(2)
}
let inputPath = args[1]
guard let data = FileManager.default.contents(atPath: inputPath),
      let doc = try? JSONDecoder().decode(InputDoc.self, from: data) else {
    emit(OutputDoc(schemaVersion: "p0c3.character_vision.v1", engine: "macos-vision",
                   engineVersion: "Vision", available: false, reason: "INPUT_DECODE_FAILED", images: [], featurePairs: []))
    exit(2)
}

let outputs = doc.images.map { detectImage($0) }
var featurePairs: [PairOut] = []
var allFace: [(String, VNFeaturePrintObservation?)] = []
var allBody: [(String, VNFeaturePrintObservation?)] = []
for item in featureStore {
    allFace.append(contentsOf: item.1)
    allBody.append(contentsOf: item.2)
}
for i in 0..<allFace.count {
    for j in (i + 1)..<allFace.count {
        let faceDistance = featureDistance(allFace[i].1, allFace[j].1)
        let bodyDistance = featureDistance(allBody[i].1, allBody[j].1)
        if faceDistance != nil || bodyDistance != nil {
            featurePairs.append(PairOut(a: allFace[i].0, b: allFace[j].0,
                                        faceDistance: faceDistance, bodyDistance: bodyDistance))
        }
    }
}
emit(OutputDoc(
    schemaVersion: "p0c3.character_vision.v1",
    engine: "macos-vision",
    engineVersion: "VNImageRequestHandler + VNGenerateImageFeaturePrint",
    available: true,
    reason: nil,
    images: outputs,
    featurePairs: featurePairs
))
