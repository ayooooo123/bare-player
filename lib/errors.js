export class PlayerError extends Error {
  constructor(msg, code, fn = PlayerError) {
    super(`${code}: ${msg}`)
    this.code = code

    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, fn)
    }
  }

  get name() {
    return 'PlayerError'
  }

  static NEEDS_FULL(msg = 'Stream requires full engine') {
    return new PlayerError(msg, 'NEEDS_FULL', PlayerError.NEEDS_FULL)
  }

  static DESTROYED(msg = 'Player is destroyed') {
    return new PlayerError(msg, 'ERR_DESTROYED', PlayerError.DESTROYED)
  }

  static NOT_OPEN(msg = 'Call open() before this operation') {
    return new PlayerError(msg, 'ERR_NOT_OPEN', PlayerError.NOT_OPEN)
  }

  static NOT_CONFIGURED(msg = 'Call open() and configure() before this operation') {
    return new PlayerError(msg, 'ERR_NOT_CONFIGURED', PlayerError.NOT_CONFIGURED)
  }

  static EMPTY_SOURCE(msg = 'Media source has zero bytes') {
    return new PlayerError(msg, 'ERR_EMPTY_SOURCE', PlayerError.EMPTY_SOURCE)
  }

  static ENGINE(msg) {
    return new PlayerError(msg, 'ERR_ENGINE', PlayerError.ENGINE)
  }

  static MAX_RETRIES(msg = 'Exceeded maximum would-block retries') {
    return new PlayerError(msg, 'ERR_MAX_RETRIES', PlayerError.MAX_RETRIES)
  }

  static MAX_STEPS(msg = 'Exceeded maximum step iterations without producing a segment') {
    return new PlayerError(msg, 'ERR_MAX_STEPS', PlayerError.MAX_STEPS)
  }

  static UNSUPPORTED(msg = 'Operation is not supported in this runtime') {
    return new PlayerError(msg, 'ERR_UNSUPPORTED', PlayerError.UNSUPPORTED)
  }
}

export default PlayerError
