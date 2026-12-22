// Forget the password and sign every device out. Restart Factory afterwards for a new setup code.
import { reset } from './setup/auth.ts'

reset()
console.log('Password removed. Restart Factory to get a new setup code.')
