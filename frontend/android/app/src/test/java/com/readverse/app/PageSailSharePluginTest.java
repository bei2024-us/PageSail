package com.readverse.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class PageSailSharePluginTest {
    @Test
    public void normalizeProcessText_rejectsNullEmptyAndWhitespace() {
        assertNull(PageSailSharePlugin.normalizeProcessText(null));
        assertNull(PageSailSharePlugin.normalizeProcessText(""));
        assertNull(PageSailSharePlugin.normalizeProcessText("  \n\t\r  "));
    }

    @Test
    public void normalizeProcessText_trimsOuterWhitespaceAndPreservesInnerContent() {
        String input = "  LoRA 核心公式\n$W = W_0 + \\frac{\\alpha}{r}BA$  ";
        assertEquals("LoRA 核心公式\n$W = W_0 + \\frac{\\alpha}{r}BA$", PageSailSharePlugin.normalizeProcessText(input));
    }

    @Test
    public void normalizeProcessText_capsAtMaxLength() {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < PageSailSharePlugin.MAX_PROCESS_TEXT_CHARS + 250; i++) {
            sb.append('a');
        }
        String result = PageSailSharePlugin.normalizeProcessText(sb);
        assertNotNull(result);
        assertEquals(PageSailSharePlugin.MAX_PROCESS_TEXT_CHARS, result.length());
    }

    @Test
    public void normalizeProcessText_doesNotSplitTrailingSurrogatePair() {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < PageSailSharePlugin.MAX_PROCESS_TEXT_CHARS - 1; i++) {
            sb.append('x');
        }
        // Mathematical bold A (U+1D400) encoded as UTF-16 surrogate pair at indices 3999 and 4000.
        sb.appendCodePoint(0x1D400);
        sb.append("tail");

        String result = PageSailSharePlugin.normalizeProcessText(sb);
        assertNotNull(result);
        assertEquals(PageSailSharePlugin.MAX_PROCESS_TEXT_CHARS - 1, result.length());
        assertFalse(Character.isHighSurrogate(result.charAt(result.length() - 1)));
        assertTrue(result.endsWith("x"));
    }
}
