import unittest

from app.services.web_quality_service import build_degraded_web_markdown, inspect_web_markdown


class WebQualityServiceTest(unittest.TestCase):
    def test_normal_article_is_ready(self):
        markdown = """# 移动端阅读体验治理

移动端长文阅读需要同时控制检索延迟、提示频率和上下文连续性。系统应当在段落进入视口后延迟触发检索，
并结合本地缓存减少重复请求。对于同一主题的多篇文档，重排模型可以将方法论一致、术语相近的片段提前。

这种设计的目标不是频繁打断用户，而是在用户真正需要证据时提供低打扰提示。质量治理还需要记录检索候选数、
重排状态和端到端延迟，从而让每次模型调整都有可回溯依据。
"""

        result = inspect_web_markdown(markdown, "https://example.com/article")

        self.assertEqual(result.status, "ready")
        self.assertFalse(result.is_degraded)
        self.assertGreaterEqual(result.text_length, 180)

    def test_login_page_is_degraded(self):
        markdown = """# 请先登录

登录后查看完整内容

手机号登录
验证码登录
注册账号
"""

        result = inspect_web_markdown(markdown, "https://example.com/private")

        self.assertEqual(result.status, "degraded")
        self.assertEqual(result.reason_code, "login_required")
        self.assertTrue(result.is_degraded)

    def test_javascript_shell_is_degraded(self):
        markdown = """Title: App
URL Source: https://example.com/app
Markdown Content:

Please enable JavaScript to continue. Checking your browser before accessing the site.
"""

        result = inspect_web_markdown(markdown, "https://example.com/app")

        self.assertEqual(result.status, "degraded")
        self.assertEqual(result.reason_code, "javascript_shell")

    def test_degraded_markdown_records_reason(self):
        quality = inspect_web_markdown("# 404 Not Found\n页面不存在", "https://example.com/missing")

        markdown = build_degraded_web_markdown(
            source_url="https://example.com/missing",
            title="404 Not Found",
            quality=quality,
        )

        self.assertIn("未能抓取完整网页正文，仅保留了抓取记录。", markdown)
        self.assertIn("- 原因：", markdown)
        self.assertIn("- 原因码：not_found", markdown)
        self.assertIn("not_found", markdown)
        self.assertIn("https://example.com/missing", markdown)

    def test_jina_upstream_error_is_degraded(self):
        markdown = """Warning: Target URL returned error 429: Too Many Requests

# Too Many Requests

稍后再试。
"""

        result = inspect_web_markdown(markdown, "https://api.readgzh.site/rd?url=https://mp.weixin.qq.com/s/demo")

        self.assertEqual(result.status, "degraded")
        self.assertEqual(result.reason_code, "upstream_rate_limited")


if __name__ == "__main__":
    unittest.main()
