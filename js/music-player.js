/**
 * 侧边栏微型音乐播放器
 *
 * 设计要点：
 * - 全站只创建一个 Audio 实例，且不放在被 Pjax 替换的 DOM 里，
 *   所以用 Pjax 切换页面时音乐不会中断，进度也保留。
 * - 按钮使用 document 事件委托，Pjax 替换侧边栏后无需重新绑定。
 * - 歌单由 card_music.pug 输出在 .music-playlist 的 JSON 中。
 */
(function () {
  'use strict'

  if (window.__musicPlayer) return

  const FALLBACK_COVER = '/music/cover-default.svg'
  const VOLUME_STORAGE_KEY = 'music-player-volume'
  const audio = new Audio()
  audio.preload = 'none'

  let playlist = []
  let current = 0
  let hasSource = false
  let loading = false
  let listOpen = false
  let lastAudibleVolume = 100

  let eventsBound = false
  let lastErrorAt = 0

  // 记住上次设置的音量（静音状态只在当前页面会话内保留，刷新后按上次音量播放）
  try {
    const savedVolume = window.localStorage.getItem(VOLUME_STORAGE_KEY)
    if (savedVolume !== null) {
      const value = Number(savedVolume)
      if (Number.isFinite(value)) {
        const percent = Math.max(0, Math.min(100, Math.round(value)))
        audio.volume = percent / 100
        if (percent > 0) lastAudibleVolume = percent
      }
    }
  } catch (error) {
    // 隐私模式等环境下 localStorage 不可用，保持默认音量即可
  }

  // 暴露出来方便调试（例如在控制台查看 window.__musicPlayer.audio）
  window.__musicPlayer = { audio }

  const players = () => Array.from(document.querySelectorAll('[data-music-player]'))

  const parsePlaylist = () => {
    const node = document.querySelector('.music-playlist')
    if (!node) return []
    try {
      const list = JSON.parse(node.textContent || '[]')
      return Array.isArray(list) ? list.filter(item => item && item.src) : []
    } catch (error) {
      console.warn('[music-player] 歌单解析失败：', error)
      return []
    }
  }

  const formatTime = seconds => {
    const total = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0
    const minutes = Math.floor(total / 60)
    const rest = total % 60
    return minutes + ':' + (rest < 10 ? '0' : '') + rest
  }

  const getSong = () => playlist[current] || null

  const notifyError = message => {
    const now = Date.now()
    if (now - lastErrorAt < 1500) return
    lastErrorAt = now
    if (window.btf && typeof window.btf.snackbarShow === 'function') {
      window.btf.snackbarShow(message)
    } else {
      console.warn('[music-player] ' + message)
    }
  }

  const updateMediaMetadata = () => {
    if (!('mediaSession' in navigator) || typeof window.MediaMetadata !== 'function') return
    const song = getSong()
    if (!song) return
    try {
      navigator.mediaSession.metadata = new window.MediaMetadata({
        title: song.title || '',
        artist: song.artist || '',
        artwork: song.cover ? [{ src: new URL(song.cover, window.location.href).href }] : []
      })
    } catch (error) {
      // Media Session 只是系统媒体控制的增强，失败时不影响页面内播放
    }
  }

  const setText = (element, text) => {
    if (element && element.textContent !== text) element.textContent = text
  }

  const renderCover = (img, song) => {
    if (!img) return
    const cover = (song && song.cover) || FALLBACK_COVER
    if (img.getAttribute('data-cover') === cover) return
    img.setAttribute('data-cover', cover)
    img.onerror = function () {
      this.onerror = null
      this.src = FALLBACK_COVER
    }
    if (img.getAttribute('src') !== cover) img.src = cover
    img.alt = (song && song.title) || ''
  }

  const syncVolumeUi = root => {
    const percent = Math.round(Math.max(0, Math.min(1, Number.isFinite(audio.volume) ? audio.volume : 0)) * 100)
    const muted = Boolean(audio.muted)
    const silent = muted || percent === 0

    const slider = root.querySelector('.music-player__volume')
    if (slider) {
      if (Number(slider.value) !== percent) slider.value = String(percent)
      slider.style.setProperty('--mp-volume', percent + '%')
      slider.setAttribute('aria-valuetext', muted ? percent + '%（已静音）' : percent + '%')
    }

    const mute = root.querySelector('[data-mp-action="mute"]')
    if (mute) {
      const label = muted ? '取消静音' : percent === 0 ? '恢复音量' : '静音'
      if (mute.getAttribute('aria-label') !== label) {
        mute.setAttribute('aria-label', label)
        mute.title = label
      }
      mute.classList.toggle('is-muted', silent)
      const icon = mute.querySelector('i')
      if (icon) {
        const iconClass = 'fas ' + (silent ? 'fa-volume-off' : percent < 50 ? 'fa-volume-low' : 'fa-volume-high')
        if (icon.className !== iconClass) icon.className = iconClass
      }
    }

    setText(root.querySelector('.music-player__volume-value'), muted ? '静音' : percent + '%')
  }

  const syncPlaylistUi = root => {
    const toggle = root.querySelector('[data-mp-action="playlist"]')
    if (toggle) {
      const expanded = String(listOpen)
      if (toggle.getAttribute('aria-expanded') !== expanded) toggle.setAttribute('aria-expanded', expanded)
      const label = listOpen ? '收起歌曲列表' : '歌曲列表'
      if (toggle.title !== label) toggle.title = label
    }

    const panel = root.querySelector('.music-player__playlist')
    if (panel && panel.hidden === listOpen) panel.hidden = !listOpen

    root.querySelectorAll('.music-player__song').forEach(button => {
      const active = Number(button.getAttribute('data-mp-index')) === current
      button.classList.toggle('is-active', active)
      if (active) button.setAttribute('aria-current', 'true')
      else button.removeAttribute('aria-current')
    })
  }

  // 根据 audio 的当前状态刷新页面上所有播放器（桌面侧边栏 + 移动端抽屉）
  const sync = () => {
    const song = getSong()
    const rawDuration = audio.duration
    const duration = Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : 0
    const rawPosition = Number.isFinite(audio.currentTime) && audio.currentTime > 0 ? audio.currentTime : 0
    const position = duration > 0 ? Math.min(rawPosition, duration) : rawPosition
    const active = hasSource && !audio.paused && !audio.ended
    const playing = active && !loading
    const spinner = loading
    const timeText = formatTime(position) + ' / ' + formatTime(duration)
    const percent = duration > 0 ? Math.max(0, Math.min(100, (position / duration) * 100)) : 0

    players().forEach(root => {
      root.classList.toggle('is-playing', playing)
      root.classList.toggle('is-loading', spinner)
      syncVolumeUi(root)
      syncPlaylistUi(root)

      setText(root.querySelector('.music-player__title'), song ? song.title || '' : '')
      setText(root.querySelector('.music-player__artist'), song ? song.artist || '' : '')
      renderCover(root.querySelector('.music-cover'), song)

      const toggle = root.querySelector('[data-mp-action="toggle"]')
      if (toggle) {
        const label = spinner ? '加载中' : active ? '暂停' : '播放'
        if (toggle.getAttribute('aria-label') !== label) {
          toggle.setAttribute('aria-label', label)
          toggle.title = label
        }
        const icon = toggle.querySelector('i')
        if (icon) {
          const iconClass = 'fas ' + (spinner ? 'fa-spinner fa-spin' : active ? 'fa-pause' : 'fa-play')
          if (icon.className !== iconClass) icon.className = iconClass
        }
      }

      const seek = root.querySelector('.music-player__seek')
      if (seek) {
        const disabled = duration <= 0
        if (seek.disabled !== disabled) seek.disabled = disabled
        const max = duration > 0 ? String(duration) : '100'
        if (seek.max !== max) seek.max = max
        if (Number(seek.value) !== position) seek.value = String(position)
        seek.style.setProperty('--mp-progress', percent.toFixed(2) + '%')
        seek.setAttribute('aria-valuetext', timeText)
      }

      setText(root.querySelector('.music-player__time'), timeText)
    })
  }

  const notifyPlayFailure = error => {
    loading = false
    sync()
    console.warn('[music-player] 播放失败：', error)
    const message = error && error.name === 'NotAllowedError'
      ? '浏览器拦截了自动播放，请再点一次播放按钮'
      : '这首歌暂时无法播放，请试试其他歌曲'
    notifyError(message)
  }

  const playAudio = () => {
    if (!hasSource) return
    loading = true
    sync()
    let request
    try {
      request = audio.play()
    } catch (error) {
      notifyPlayFailure(error)
      return
    }
    if (request && typeof request.catch === 'function') {
      request.catch(error => {
        // 切歌或暂停会中断上一次 play() 请求，这属于正常操作
        if (error && error.name === 'AbortError') return
        notifyPlayFailure(error)
      })
    }
  }

  const loadSong = (index, autoplay) => {
    const length = playlist.length
    if (!length) return
    current = ((index % length) + length) % length
    const song = getSong()
    hasSource = true
    loading = Boolean(autoplay)
    audio.preload = 'metadata'
    audio.src = song.src
    audio.load()
    updateMediaMetadata()
    sync()
    if (autoplay) playAudio()
  }

  const togglePlay = () => {
    if (!playlist.length) return
    if (!hasSource) {
      loadSong(current, true)
      return
    }
    if (audio.paused || audio.ended) {
      if (audio.ended) audio.currentTime = 0
      playAudio()
    } else {
      audio.pause()
    }
  }

  // 切到上一首 / 下一首：播放中继续播放，暂停时保持暂停
  const stepTrack = delta => {
    if (!playlist.length) return
    const autoplay = hasSource && ((!audio.paused && !audio.ended) || Boolean(audio.error))
    loadSong(current + delta, autoplay)
  }

  const onSeekInput = target => {
    const duration = audio.duration
    if (!Number.isFinite(duration) || duration <= 0) return
    const position = Math.max(0, Math.min(duration, Number(target.value) || 0))
    audio.currentTime = position
    // 立刻刷新进度条与时间，不等下一次 timeupdate
    target.style.setProperty('--mp-progress', ((position / duration) * 100).toFixed(2) + '%')
    const root = target.closest('[data-music-player]')
    setText(root && root.querySelector('.music-player__time'), formatTime(position) + ' / ' + formatTime(duration))
  }

  const saveVolume = () => {
    try {
      window.localStorage.setItem(VOLUME_STORAGE_KEY, String(Math.round(audio.volume * 100)))
    } catch (error) {
      // localStorage 不可用时，本次会话内仍然生效
    }
  }

  const setAudioVolume = value => {
    const percent = Math.max(0, Math.min(100, Math.round(Number(value) || 0)))
    audio.volume = percent / 100
    if (percent > 0) {
      // 拖动音量条时自动解除静音
      lastAudibleVolume = percent
      audio.muted = false
    }
    saveVolume()
    sync()
  }

  const toggleMute = () => {
    const percent = Math.round(audio.volume * 100)
    if (audio.muted || percent === 0) {
      if (percent === 0) audio.volume = lastAudibleVolume / 100
      audio.muted = false
    } else {
      audio.muted = true
    }
    saveVolume()
    sync()
  }

  const setListOpen = open => {
    listOpen = Boolean(open)
    players().forEach(syncPlaylistUi)
  }

  const selectSong = index => {
    if (!Number.isInteger(index) || index < 0 || index >= playlist.length) return
    if (index === current && hasSource && !audio.error) {
      if (audio.paused || audio.ended) {
        if (audio.ended) audio.currentTime = 0
        playAudio()
      }
      return
    }
    loadSong(index, true)
  }

  const bindEvents = () => {
    if (eventsBound) return
    eventsBound = true

    document.addEventListener('click', event => {
      const target = event.target && event.target.closest
        ? event.target.closest('[data-mp-action]')
        : null
      if (!target) return
      const action = target.getAttribute('data-mp-action')
      if (action === 'toggle') togglePlay()
      else if (action === 'prev') stepTrack(-1)
      else if (action === 'next') stepTrack(1)
      else if (action === 'playlist') setListOpen(!listOpen)
      else if (action === 'mute') toggleMute()
      else if (action === 'select') selectSong(Number(target.getAttribute('data-mp-index')))
    })

    document.addEventListener('input', event => {
      const target = event.target
      if (!target || !target.classList) return
      if (target.classList.contains('music-player__seek')) onSeekInput(target)
      else if (target.classList.contains('music-player__volume')) setAudioVolume(target.value)
    })

    audio.addEventListener('play', sync)
    audio.addEventListener('playing', () => {
      loading = false
      sync()
    })
    audio.addEventListener('pause', () => {
      loading = false
      sync()
    })
    audio.addEventListener('waiting', () => {
      if (!audio.paused) {
        loading = true
        sync()
      }
    })
    audio.addEventListener('loadedmetadata', sync)
    audio.addEventListener('durationchange', sync)
    audio.addEventListener('timeupdate', sync)
    audio.addEventListener('volumechange', sync)
    audio.addEventListener('seeked', sync)
    audio.addEventListener('ended', () => {
      // 播完自动切到下一首（列表最后一首结束后回到第一首）
      loadSong(current + 1, true)
    })
    audio.addEventListener('error', () => {
      loading = false
      sync()
      if (!hasSource) return
      console.warn('[music-player] 音频加载失败：', audio.error)
      notifyError('这首歌暂时无法播放，请试试其他歌曲')
    })

    if ('mediaSession' in navigator) {
      try {
        navigator.mediaSession.setActionHandler('play', () => {
          if (!hasSource) loadSong(current, true)
          else playAudio()
        })
        navigator.mediaSession.setActionHandler('pause', () => audio.pause())
        navigator.mediaSession.setActionHandler('previoustrack', () => loadSong(current - 1, true))
        navigator.mediaSession.setActionHandler('nexttrack', () => loadSong(current + 1, true))
        navigator.mediaSession.setActionHandler('seekto', details => {
          if (!Number.isFinite(audio.duration) || details.seekTime == null) return
          const position = Math.max(0, Math.min(audio.duration, details.seekTime))
          if (details.fastSeek && typeof audio.fastSeek === 'function') audio.fastSeek(position)
          else audio.currentTime = position
          sync()
        })
      } catch (error) {
        // 某些浏览器不支持个别 action，忽略即可
      }
    }
  }

  const mount = () => {
    const list = parsePlaylist()
    if (list.length) {
      playlist = list
      if (current >= playlist.length) current = 0
    }
    bindEvents()
    sync()
  }

  // Pjax 只替换 #body-wrap / .js-pjax 等区域，音乐要继续播放，新侧边栏重新同步即可
  document.addEventListener('pjax:complete', mount)

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mount)
  } else {
    mount()
  }
})()
