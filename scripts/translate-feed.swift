import Foundation
import NaturalLanguage
import Translation

private struct Article: Decodable {
    let id: String
    let title: String
    let summary: String
}

private struct TranslationResult: Codable {
    var title: String?
    var summary: String?
}

private struct BatchResult: Encodable {
    var items: [String: TranslationResult] = [:]
    var error: String?
}

@main
struct FeedTranslator {
    static func main() async throws {
        let input = FileHandle.standardInput.readDataToEndOfFile()
        let articles = try JSONDecoder().decode([Article].self, from: input)
        let result: BatchResult
        if #available(macOS 26, *) {
            result = await translate(articles)
        } else {
            result = BatchResult(error: "Apple 自动翻译需要 macOS 26 或更新版本。")
        }
        try FileHandle.standardOutput.write(contentsOf: JSONEncoder().encode(result))
    }

    @available(macOS 26, *)
    private static func translate(_ articles: [Article]) async -> BatchResult {
        let target = Locale.Language(identifier: "zh-Hans")
        var result = BatchResult()
        var groups: [String: [Article]] = [:]
        for article in articles {
            let language = NLLanguageRecognizer.dominantLanguage(for: article.title + "\n" + article.summary)
            if let language, language != .simplifiedChinese, language != .traditionalChinese {
                groups[language.rawValue, default: []].append(article)
            } else {
                result.items[article.id] = TranslationResult()
            }
        }

        let availability = LanguageAvailability()
        for (language, group) in groups.sorted(by: { $0.key < $1.key }) {
            let source = Locale.Language(identifier: language)
            let status = await availability.status(from: source, to: target)
            if status == .unsupported {
                for article in group { result.items[article.id] = TranslationResult() }
                continue
            }
            let session = TranslationSession(installedSource: source, target: target)
            let requests = group.flatMap { article -> [TranslationSession.Request] in
                let title = TranslationSession.Request(sourceText: article.title, clientIdentifier: "\(article.id):title")
                guard !article.summary.isEmpty else { return [title] }
                let summary = TranslationSession.Request(sourceText: article.summary, clientIdentifier: "\(article.id):summary")
                return [title, summary]
            }
            do {
                let translations = try await session.translations(from: requests)
                for translation in translations {
                    guard let parts = translation.clientIdentifier?.split(separator: ":"), parts.count == 2 else { continue }
                    let id = String(parts[0])
                    let text = translation.targetText.trimmingCharacters(in: .whitespacesAndNewlines)
                    let translated = text.isEmpty || text == translation.sourceText ? nil : text
                    if parts[1] == "title" {
                        result.items[id, default: TranslationResult()].title = translated
                    } else {
                        result.items[id, default: TranslationResult()].summary = translated
                    }
                }
            } catch TranslationError.notInstalled {
                result.error = "请在系统设置 → 通用 → 语言与地区 → 翻译语言中下载所需语言（如英语和简体中文），然后刷新此来源。"
            } catch {
                if result.error == nil { result.error = "Apple 翻译暂时不可用，请稍后刷新此来源。" }
            }
        }
        return result
    }
}
