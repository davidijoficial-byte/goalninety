import SwiftUI
import WebKit

struct ContentView: View {
    var body: some View {
        GoalninetyWebView()
            .ignoresSafeArea()
            .background(Color(red: 7/255, green: 19/255, blue: 14/255))
    }
}

struct GoalninetyWebView: UIViewRepresentable {
    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.isOpaque = false
        webView.backgroundColor = UIColor(red: 7/255, green: 19/255, blue: 14/255, alpha: 1)
        webView.scrollView.backgroundColor = webView.backgroundColor
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.allowsBackForwardNavigationGestures = true

        if let pageURL = Bundle.main.url(forResource: "index", withExtension: "html") {
            webView.loadFileURL(pageURL, allowingReadAccessTo: pageURL.deletingLastPathComponent())
        }
        return webView
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}
}
