// Forget the password and sign every device out. Restart TigerMilk afterwards for a new setup code.
import { reset } from './setup/auth.ts'

reset()
console.log('Password removed. Restart TigerMilk to get a new setup code.')
