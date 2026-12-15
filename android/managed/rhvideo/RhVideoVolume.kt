package com.railgunhamster.rhfiles

import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import java.util.WeakHashMap
import org.json.JSONObject

/** RHVideo-only master gain. Local file playback and system volume are untouched.
 * Logical per-player gains survive master mute and unmute. Calls run on UI thread. */
@UnstableApi
internal object RhVideoVolume {
  private const val PERCEPTUAL_BASE = 50.0
  private val players=WeakHashMap<ExoPlayer,Float>()
  private var master=20
  internal fun perceptualGain(level:Float):Float {
    val p = level.toDouble().coerceIn(0.0, 1.0)
    if (p <= 0.0) return 0f
    if (p >= 1.0) return 1f
    return ((Math.pow(PERCEPTUAL_BASE, p) - 1.0) / (PERCEPTUAL_BASE - 1.0)).toFloat()
  }
  internal fun perceptualLevel(gain:Float):Float {
    val a = gain.toDouble().coerceIn(0.0, 1.0)
    if (a <= 0.0) return 0f
    if (a >= 1.0) return 1f
    return (Math.log(1.0 + (PERCEPTUAL_BASE - 1.0) * a) / Math.log(PERCEPTUAL_BASE)).toFloat()
  }
  fun track(player:ExoPlayer,local:Float=1f){players[player]=local.coerceIn(0f,1f);apply(player)}
  fun tracked(player:ExoPlayer)=players.containsKey(player)
  fun local(player:ExoPlayer)=players[player]?:perceptualLevel(player.volume)
  fun setLocal(player:ExoPlayer,value:Float){
    val clamped = value.coerceIn(0f,1f)
    if(tracked(player)){players[player]=clamped;apply(player)}else player.volume=perceptualGain(clamped)
  }
  fun untrack(player:ExoPlayer){players.remove(player)}
  private fun apply(player:ExoPlayer){player.volume=perceptualGain((players[player]?:1f)*master/100f)}
  fun set(value:Int):JSONObject {require(value in 0..100){"页面音量范围是 0–100"};master=value;players.keys.toList().forEach(::apply);return JSONObject().put("volume",master)}
}
