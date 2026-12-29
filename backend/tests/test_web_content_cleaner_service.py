import unittest

from app.services.web_content_cleaner_service import clean_web_markdown


class WebContentCleanerServiceTest(unittest.TestCase):
    def test_removes_qr_code_and_promotion_blocks(self):
        markdown = """# 移动端阅读体验

正文第一段，介绍移动端阅读助手如何减少打扰并聚焦文章理解。

![扫码关注公众号](https://cdn.example.com/assets/qrcode.png)

长按识别二维码，关注公众号获取更多资料。

正文第二段，继续说明检索、摘要与阅读进度之间的关系。
"""

        result = clean_web_markdown(markdown)

        self.assertIn("正文第一段", result.clean_markdown)
        self.assertIn("正文第二段", result.clean_markdown)
        self.assertNotIn("二维码", result.clean_markdown)
        self.assertNotIn("qrcode", result.clean_markdown)
        self.assertEqual(result.removed_reason_counts["qr_or_promotion_image"], 1)
        self.assertEqual(result.removed_reason_counts["promotion"], 1)

    def test_removes_comment_section_and_emoji_noise(self):
        markdown = """# 文章标题

这是文章正文。它应该被保留下来，用于摘要、RAG 和 TTS。

😂😂😂

## 热门评论

网友 A：哈哈哈哈哈。

网友 B：表情包太好笑了。
"""

        result = clean_web_markdown(markdown)

        self.assertIn("这是文章正文", result.clean_markdown)
        self.assertNotIn("热门评论", result.clean_markdown)
        self.assertNotIn("网友 A", result.clean_markdown)
        self.assertNotIn("😂", result.clean_markdown)
        self.assertEqual(result.removed_reason_counts["comment_section"], 3)
        self.assertEqual(result.removed_reason_counts["emoji_noise"], 1)

    def test_unclosed_code_fence_does_not_disable_denoising(self):
        # WB-Q3：一条未闭合的 ``` 之后跟随评论区噪声。修复前未闭合栅栏会把其后整篇
        # 并成一个“代码块”整体保留、跳过所有降噪；修复后未闭合即关闭 fence 感知，
        # 后续噪声照常被清理，而真正的代码行仍作为正文证据保留。
        markdown = """# 文章标题

这是文章正文，应被保留用于摘要、RAG 和 TTS。

```python
def example():
    return 1

## 热门评论

网友 A：哈哈哈哈哈。

网友 B：表情包太好笑了。
"""

        result = clean_web_markdown(markdown)

        self.assertIn("这是文章正文", result.clean_markdown)
        self.assertIn("def example", result.clean_markdown)
        self.assertNotIn("热门评论", result.clean_markdown)
        self.assertNotIn("网友 A", result.clean_markdown)

    def test_keeps_article_images_without_promotion_signals(self):
        markdown = """# 技术图解

下面的图表展示了客户端缓存与远端向量同步的关系。

![向量同步流程图](https://cdn.example.com/images/vector-sync-chart.png)

正文继续解释图表中的增量同步策略。
"""

        result = clean_web_markdown(markdown)

        self.assertIn("![向量同步流程图]", result.clean_markdown)
        self.assertEqual(result.removed_blocks_count, 0)

    def test_extracts_news_article_from_site_shell(self):
        markdown = """Title: 中方提前启动稀土出口专项管制？外交部回应

URL Source: https://news.sina.com.cn/c/2026-05-28/doc-inhzmtwq0171809.shtml

Markdown Content:

# 中方提前启动稀土出口专项管制？外交部回应_新浪新闻

* [新浪首页](http://www.sina.com.cn/)
* [新闻](http://news.sina.com.cn/)
* [体育](http://sports.sina.com.cn/)
* [财经](http://finance.sina.com.cn/)
* [娱乐](http://ent.sina.com.cn/)

[注册](https://login.sina.com.cn/signup/signup?entry=news)

新浪微博、博客、邮箱帐号，请直接登录

* 加载中...[换个账号登录](javascript:;)
* [登录](javascript:;) - [x] 下次自动登录

![Image 15: 新浪新闻客户端](https://n.sinaimg.cn/business/app.png)

新浪新闻客户端

新闻

图片

视频

# 中方提前启动稀土出口专项管制？外交部回应

中方提前启动稀土出口专项管制？外交部回应

2026年05月28日 15:41 作者

[举报](https://news.sina.com.cn/report)[缩小字体](javascript:;)[放大字体](javascript:;)[收藏](javascript:;)[微博](javascript:;)[微信](javascript:;)[分享](javascript:;)

5月28日，外交部发言人毛宁主持例行记者会。

今日俄罗斯记者提问，近日，中国驻美国大使馆在海外社交媒体账号发布了一张图片，称中方将依据国内法规对稀土金属实施出口管制。请问中方为何决定提前启动专项管制？

![Image 26: 毛宁 资料图。图源：外交部网站](https://k.sinaimg.cn/news/maoning.jpg)毛宁 资料图。图源：外交部网站

来源：北京日报客户端

责任编辑：陈琰 SN225

[赛博对话](https://weibo.com/u/5893229038)

_[57](https://comment5.news.sina.com.cn/comment/skin/default.html)_ 条评论|_[450](https://comment5.news.sina.com.cn/comment/skin/default.html)_ 人参与 网友评论

网友 A：看来就是美方答应的某些事没做到。
"""

        result = clean_web_markdown(markdown)

        self.assertIn("# 中方提前启动稀土出口专项管制？外交部回应", result.clean_markdown)
        self.assertIn("外交部发言人毛宁主持例行记者会", result.clean_markdown)
        self.assertIn("毛宁 资料图", result.clean_markdown)
        self.assertIn("责任编辑：陈琰 SN225", result.clean_markdown)
        self.assertNotIn("新浪首页", result.clean_markdown)
        self.assertNotIn("换个账号登录", result.clean_markdown)
        self.assertNotIn("新浪新闻客户端", result.clean_markdown)
        self.assertNotIn("缩小字体", result.clean_markdown)
        self.assertNotIn("赛博对话", result.clean_markdown)
        self.assertNotIn("网友 A", result.clean_markdown)

    def test_removes_common_community_shell_blocks(self):
        markdown = """# 深度学习工程实践

[![Image 3: CSDN首页](https://img-home.csdnimg.cn/logo.png)](https://www.csdn.net/)

搜索 AI 搜索

* 复制代码和一键运行
* 与博主大V深度互动
* 解锁海量精选资源
* 获取前沿技术资讯

[下载豆瓣客户端](https://www.douban.com/doubanapp/app)

[![Image 11: 返回主页](https://www.cnblogs.com/skins/custom/images/logo.gif)](https://www.cnblogs.com/demo/)

正文第一段介绍模型训练、推理延迟与缓存之间的关系。

正文第二段继续说明阅读应用中如何将正文证据传递给 RAG。

评论 - 29 阅读 - 1024

网友 A：这篇写得不错。
"""

        result = clean_web_markdown(markdown)

        self.assertIn("正文第一段", result.clean_markdown)
        self.assertIn("正文第二段", result.clean_markdown)
        self.assertNotIn("CSDN首页", result.clean_markdown)
        self.assertNotIn("搜索 AI", result.clean_markdown)
        self.assertNotIn("复制代码", result.clean_markdown)
        self.assertNotIn("下载豆瓣客户端", result.clean_markdown)
        self.assertNotIn("返回主页", result.clean_markdown)
        self.assertNotIn("网友 A", result.clean_markdown)


    def test_extracts_stackoverflow_question_answer_and_code(self):
        markdown = """# Why is processing a sorted array faster than processing an unsorted array?

Ask Question

Asked 13 years ago Modified 2 years ago Viewed 1.3m times

Here is a piece of C++ code that shows some very peculiar behavior. Sorting the data makes the loop about six times faster.

```cpp
std::sort(data, data + arraySize);

for (unsigned i = 0; i < 100000; ++i) {
    long sum = 0;

    if (data[i] >= 128)
        sum += data[i];
}
```

Share Improve this question Follow

Sorted by: Reset to default Highest score (default)

You are a victim of branch prediction failure. The processor guesses the branch direction and flushes the pipeline when the guess is wrong, so predictable sorted data executes much faster.

```text
T = branch taken
N = branch not taken

data[] = 226, 185, 125, 158, 198, 144 ...
```

Add a comment

Your Answer

Sign up using Google. Post Your Answer.

Not the answer you're looking for? Browse other questions tagged java c++ performance.

Hot Network Questions

* [Why do cats purr?](https://example.com/q1)
* [How to exit vim?](https://example.com/q2)
"""

        result = clean_web_markdown(markdown)

        self.assertIn("Why is processing a sorted array faster", result.clean_markdown)
        self.assertIn("peculiar behavior", result.clean_markdown)
        self.assertIn("branch prediction failure", result.clean_markdown)
        self.assertIn("std::sort(data, data + arraySize);", result.clean_markdown)
        self.assertIn("sum += data[i];", result.clean_markdown)
        self.assertIn("N = branch not taken", result.clean_markdown)
        self.assertNotIn("Ask Question", result.clean_markdown)
        self.assertNotIn("Viewed 1.3m times", result.clean_markdown)
        self.assertNotIn("Improve this question", result.clean_markdown)
        self.assertNotIn("Sorted by", result.clean_markdown)
        self.assertNotIn("Add a comment", result.clean_markdown)
        self.assertNotIn("Your Answer", result.clean_markdown)
        self.assertNotIn("Hot Network Questions", result.clean_markdown)
        self.assertNotIn("How to exit vim", result.clean_markdown)
        self.assertGreaterEqual(result.removed_reason_counts["qa_shell"], 5)

    def test_keeps_code_fence_with_blank_lines_and_noise_words_intact(self):
        markdown = """# 会话鉴权实现笔记

下面的示例展示如何在中间件里校验会话。

```python
def login(request):
    # 登录 注册 分享 收藏 等关键词出现在代码里不应触发降噪

    session = request.session
    return session.get("user")
```

正文继续解释会话过期与刷新策略。
"""

        result = clean_web_markdown(markdown)

        self.assertIn('return session.get("user")', result.clean_markdown)
        self.assertIn("# 登录 注册 分享 收藏", result.clean_markdown)
        self.assertIn("正文继续解释会话过期", result.clean_markdown)
        self.assertEqual(result.removed_blocks_count, 0)

    def test_extracts_wikipedia_definition_from_site_shell(self):
        markdown = """跳转到内容

* [首页](https://zh.wikipedia.org/)
* [分类索引](https://zh.wikipedia.org/wiki/Portal:%E5%88%86%E7%B1%BB)
* [特色内容](https://zh.wikipedia.org/wiki/Portal:%E7%89%B9%E8%89%B2)
* [新闻动态](https://zh.wikipedia.org/wiki/Portal:%E6%96%B0%E9%97%BB)

# 人工智能

维基百科，自由的百科全书

人工智能（英语：[artificial intelligence](https://en.wikipedia.org/wiki/AI)）是研究[机器学习](https://zh.wikipedia.org/wiki/ML)、[自然语言处理](https://zh.wikipedia.org/wiki/NLP)、[计算机视觉](https://zh.wikipedia.org/wiki/CV)与[知识表示](https://zh.wikipedia.org/wiki/KR)的学科，目标是让机器具备感知、推理与决策能力。

## 历史[编辑](https://zh.wikipedia.org/w/index.php?title=AI&action=edit)

人工智能研究起源于二十世纪五十年代的达特茅斯会议，此后经历了多次发展浪潮与低谷。

查 论 编

分类：人工智能 计算机科学

本页面最后修订于2026年5月12日 (星期二) 10:32。
"""

        result = clean_web_markdown(markdown)

        self.assertIn("是研究", result.clean_markdown)
        self.assertIn("感知、推理与决策能力", result.clean_markdown)
        self.assertIn("达特茅斯会议", result.clean_markdown)
        self.assertIn("## 历史", result.clean_markdown)
        self.assertNotIn("[编辑]", result.clean_markdown)
        self.assertNotIn("action=edit", result.clean_markdown)
        self.assertNotIn("跳转到内容", result.clean_markdown)
        self.assertNotIn("维基百科，自由的百科全书", result.clean_markdown)
        self.assertNotIn("分类索引", result.clean_markdown)
        self.assertNotIn("查 论 编", result.clean_markdown)
        self.assertNotIn("本页面最后修订于", result.clean_markdown)
        self.assertGreaterEqual(result.removed_reason_counts["encyclopedia_shell"], 4)

    def test_extracts_baike_definition_from_site_shell(self):
        markdown = """百度首页

进入词条

全站搜索

# 人工智能

播报 编辑 锁定 讨论 上传视频

秒懂百科·懂啦：人工智能是什么

人工智能（Artificial Intelligence），英文缩写为 AI，是研究开发用于模拟、延伸和扩展人的智能的理论、方法、技术及应用系统的一门新的技术科学。

人工智能的研究方向包括机器学习、知识表示、自然语言处理、计算机视觉与机器人学，应用覆盖教育、医疗、制造和交通等行业。

词条图册 更多图册

词条统计 浏览次数：8,920,133 编辑次数：312次历史版本

©2026 Baidu 使用百度前必读 | 百科协议 | 隐私政策 | 百度百科合作平台 | 京ICP证030173号
"""

        result = clean_web_markdown(markdown)

        self.assertIn("# 人工智能", result.clean_markdown)
        self.assertIn("是研究开发用于模拟、延伸和扩展人的智能", result.clean_markdown)
        self.assertIn("研究方向包括机器学习", result.clean_markdown)
        self.assertNotIn("百度首页", result.clean_markdown)
        self.assertNotIn("播报 编辑", result.clean_markdown)
        self.assertNotIn("秒懂百科", result.clean_markdown)
        self.assertNotIn("词条图册", result.clean_markdown)
        self.assertNotIn("词条统计", result.clean_markdown)
        self.assertNotIn("使用百度前必读", result.clean_markdown)
        self.assertGreaterEqual(result.removed_reason_counts["encyclopedia_shell"], 5)

    def test_tail_truncation_is_logged_not_silent(self):
        # WB-Q4：评论区触发尾区截断后还有块时，丢弃不再静默——记录丢弃块数与触发块。
        markdown = """# 文章标题

这是正文，应当保留。

## 热门评论

网友 A：评论一。

网友 B：评论二。

广告：快来下载 App。
"""
        with self.assertLogs("app.services.web_content_cleaner_service", level="INFO") as captured:
            result = clean_web_markdown(markdown)

        self.assertIn("这是正文", result.clean_markdown)
        self.assertNotIn("网友 A", result.clean_markdown)
        self.assertTrue(any("tail-truncated" in line for line in captured.output))

    def test_extract_jina_title_and_low_signal_filtering(self):
        from app.services.web_content_cleaner_service import extract_jina_title, is_low_signal_web_title

        md = "Title: TextGrad: Automatic Differentiation via Text | arXiv\n\nURL Source: https://arxiv.org/html/2406.07496\n\nMarkdown Content:\nBody"
        self.assertEqual(extract_jina_title(md), "TextGrad: Automatic Differentiation via Text")
        self.assertTrue(is_low_signal_web_title("2406.07496"))
        self.assertTrue(is_low_signal_web_title("\\reportnumber"))
        self.assertTrue(is_low_signal_web_title("August 24, 2026"))
        self.assertFalse(is_low_signal_web_title("TextGrad: Automatic Differentiation via Text"))
        self.assertIsNone(extract_jina_title("Title: 2406.07496\n\nURL Source: https://arxiv.org/html/2406.07496"))


if __name__ == "__main__":
    unittest.main()
