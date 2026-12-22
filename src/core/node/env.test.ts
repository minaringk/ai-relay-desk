import { describe, expect, it } from 'vitest'
import { cleanEnv, scrubForeignHostEnv } from './env'

describe('다른 앱 호스트 변수 차단', () => {
  it('ORCA_* 는 빼고 나머지는 그대로', () => {
    const env = { PATH: '/bin', HOME: '/h', ORCA_CLI_COMMAND: '/x/orca', ORCA_AGENT_SESSION_ID: 'a', ORCAFE: 'keep' }
    expect(cleanEnv(env)).toEqual({ PATH: '/bin', HOME: '/h', ORCAFE: 'keep' })
    expect(env.ORCA_CLI_COMMAND).toBe('/x/orca')
  })
  it('프로세스 env에서 지우기', () => {
    const env: NodeJS.ProcessEnv = { ORCA_CLI_BIN_DIR: '/x', A: '1' }
    expect(scrubForeignHostEnv(env)).toEqual(['ORCA_CLI_BIN_DIR'])
    expect(env).toEqual({ A: '1' })
  })
})
