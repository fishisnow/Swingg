import AppKit

// macOS icon sizes share the same composition and optical margins.
let output = URL(fileURLWithPath: CommandLine.arguments[1])
func point(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x, y: y) }
func render(_ size: Int) throws -> Data {
    let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size,
        bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
        colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    let gc = NSGraphicsContext(bitmapImageRep: bitmap)!.cgContext
    gc.scaleBy(x: CGFloat(size)/100, y: CGFloat(size)/100)
    gc.translateBy(x: 0, y: 100)
    gc.scaleBy(x: 1, y: -1)
    let plate = CGPath(roundedRect: CGRect(x: 8, y: 8, width: 84, height: 84),
                       cornerWidth: 20, cornerHeight: 20, transform: nil)
    gc.addPath(plate)
    gc.clip()
    let colors = [CGColor(srgbRed: 0.20, green: 0.27, blue: 0.39, alpha: 1),
                  CGColor(srgbRed: 0.06, green: 0.10, blue: 0.18, alpha: 1)]
    let gradient = CGGradient(colorsSpace: CGColorSpace(name: CGColorSpace.sRGB)!,
                              colors: colors as CFArray, locations: [0, 1])!
    gc.drawLinearGradient(gradient, start: point(24, 8), end: point(78, 92), options: [])
    // A folded sheet with a corner lifted like an outgoing message.
    gc.move(to: point(30, 25))
    gc.addLine(to: point(55, 25))
    gc.addLine(to: point(73, 43))
    gc.addLine(to: point(73, 72))
    gc.addQuadCurve(to: point(68, 77), control: point(73, 77))
    gc.addLine(to: point(32, 77))
    gc.addQuadCurve(to: point(27, 72), control: point(27, 77))
    gc.addLine(to: point(27, 29))
    gc.addQuadCurve(to: point(30, 25), control: point(27, 25))
    gc.closePath()
    gc.setFillColor(gray: 0.99, alpha: 1)
    gc.fillPath()
    gc.move(to: point(55, 25))
    gc.addLine(to: point(73, 43))
    gc.addLine(to: point(55, 43))
    gc.closePath()
    gc.setFillColor(red: 0.58, green: 0.74, blue: 0.96, alpha: 1)
    gc.fillPath()
    gc.setStrokeColor(red: 0.22, green: 0.33, blue: 0.51, alpha: 1)
    gc.setLineWidth(4)
    gc.setLineCap(.round)
    for (height, end) in [(52.0, 62.0), (63.0, 55.0)] {
        gc.move(to: point(37, height))
        gc.addLine(to: point(end, height))
    }
    gc.strokePath()
    return bitmap.representation(using: .png, properties: [:])!
}
for size in [16,32,128,256,512] {
    for scale in [1,2] {
        let suffix = scale == 1 ? "" : "@2x"
        let filename = "icon_\(size)x\(size)\(suffix).png"
        try render(size*scale).write(to:output.appendingPathComponent(filename))
    }
}
