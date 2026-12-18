package com.readverse.app;

import android.os.Bundle;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.nio.file.Files;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(name = "LocalPodcast")
public class LocalPodcastPlugin extends Plugin {
    private final AtomicBoolean busy = new AtomicBoolean();

    @PluginMethod
    public void synthesize(PluginCall call) {
        if (!busy.compareAndSet(false, true)) {
            call.reject("本机正在生成播客，请稍后再试。");
            return;
        }
        new Thread(() -> generate(call), "PageSail-Podcast").start();
    }

    private void generate(PluginCall call) {
        TextToSpeech engine = null;
        File directory = new File(getContext().getCacheDir(), "podcast-synthesis");
        try {
            JSArray lines = call.getArray("lines");
            if (lines == null || lines.length() != 4) throw new Exception("伴读脚本不完整。");
            if (!directory.isDirectory() && !directory.mkdirs()) throw new Exception("无法创建临时音频目录。");
            clean(directory);
            CompletableFuture<Integer> initialized = new CompletableFuture<>();
            engine = new TextToSpeech(getContext(), initialized::complete);
            if (initialized.get(15, TimeUnit.SECONDS) != TextToSpeech.SUCCESS)
                throw new Exception("无法初始化系统语音引擎。");
            Set<Voice> voices = engine.getVoices();
            Voice selected = null;
            if (voices != null) for (Voice voice : voices) {
                if (!voice.isNetworkConnectionRequired() && Locale.CHINESE.getLanguage().equals(voice.getLocale().getLanguage())
                    && !voice.getFeatures().contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED)) {
                    selected = voice;
                    break;
                }
            }
            if (selected == null || engine.setVoice(selected) != TextToSpeech.SUCCESS)
                throw new Exception("请在系统文字转语音设置中安装中文离线语音包后重试。");
            String rate = call.getString("rate", "normal");
            engine.setSpeechRate("slow".equals(rate) ? 0.85f : "fast".equals(rate) ? 1.2f : 1f);
            ConcurrentHashMap<String, CompletableFuture<Boolean>> pending = new ConcurrentHashMap<>();
            engine.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                public void onStart(String id) {}
                public void onDone(String id) { finish(id, true); }
                public void onError(String id) { finish(id, false); }
                private void finish(String id, boolean ok) {
                    CompletableFuture<Boolean> result = pending.get(id);
                    if (result != null) result.complete(ok);
                }
            });
            JSArray files = new JSArray();
            for (int i = 0; i < lines.length(); i++) {
                String line = lines.getString(i);
                if (line.isEmpty() || line.length() > 256) throw new Exception("伴读台词长度异常。");
                String id = "line-" + i;
                File output = new File(directory, id + ".wav");
                CompletableFuture<Boolean> result = new CompletableFuture<>();
                pending.put(id, result);
                if (engine.synthesizeToFile(line, new Bundle(), output, id) != TextToSpeech.SUCCESS
                    || !result.get(45, TimeUnit.SECONDS) || output.length() <= 44 || output.length() > 8000000)
                    throw new Exception("系统语音引擎未能生成可用的音频。");
                files.put(Base64.encodeToString(Files.readAllBytes(output.toPath()), Base64.NO_WRAP));
            }
            JSObject response = new JSObject();
            response.put("files", files);
            call.resolve(response);
        } catch (Exception error) {
            call.reject(error instanceof java.util.concurrent.TimeoutException ? "系统语音引擎响应超时，请重试。" :
                (error.getMessage() == null ? "本地语音合成失败，请重试。" : error.getMessage()));
        } finally {
            if (engine != null) { engine.stop(); engine.shutdown(); }
            clean(directory);
            busy.set(false);
        }
    }

    private void clean(File directory) {
        File[] files = directory.listFiles();
        if (files != null) for (File file : files) file.delete();
    }
}
