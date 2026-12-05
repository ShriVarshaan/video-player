import { describe, expect, it } from 'vitest'
import { apiMethods, channelFor, eventChannel } from '@shared/api'

describe('channelFor', () => {
  it('derives the channel from domain and method', () => {
    expect(channelFor('settings', 'get')).toBe('vp:settings.get')
  })
})

describe('apiMethods', () => {
  it('lists every method of each domain', () => {
    expect(Object.keys(apiMethods.settings)).toEqual(['get', 'set'])
    expect(Object.keys(apiMethods.app)).toEqual(['getInfo', 'setupState', 'finishSetup', 'openLink', 'notices'])
    expect(Object.keys(apiMethods.library)).toEqual(['addFolder', 'removeFolder', 'listFolders', 'rescan', 'list', 'getShow', 'wall', 'getTitle', 'searchDocs'])
    expect(Object.keys(apiMethods.metadata)).toEqual(['setTmdbKey', 'status'])
    expect(Object.keys(apiMethods.updates)).toEqual(['state', 'check', 'install', 'later', 'skip', 'restart'])
    expect(Object.keys(apiMethods.stream)).toEqual(['status', 'setEnabled', 'newCode', 'forget'])
    expect(Object.keys(apiMethods.subtitles)).toEqual(['getStyle', 'setGlobalStyle', 'setTitleStyle', 'useForAll', 'resetTitle', 'getSettings', 'setSettings', 'search', 'download', 'accountStatus', 'setAccount', 'clearAccount', 'testAccount', 'nudge', 'resetTiming', 'setTiming', 'syncCues', 'syncToCue', 'exportSynced', 'autoSync', 'autoSyncReplace', 'autoSyncCancel'])
  })
})

describe('eventChannel', () => {
  it('derives event channels', () => {
    expect(eventChannel('library.changed')).toBe('vp:event.library.changed')
  })
})
