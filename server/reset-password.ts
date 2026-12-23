// Forget the password and sign every device out. Restart Tigermilk afterwards for a new setup code.
import { reset } from './setup/auth.ts'

reset()
console.log('Password removed. Restart Tigermilk to get a new setup code.')
