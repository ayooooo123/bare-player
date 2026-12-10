import PlayerError from '../errors.js'

export class FileSource {
  constructor() {
    throw PlayerError.UNSUPPORTED('FileSource is not supported in browser environments')
  }
}

export default FileSource
