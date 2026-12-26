import { loginUser, signupUser } from '../services/auth.service.js';
import { validateLoginInput, validateSignupInput } from '../validators/auth.validator.js';

export const signup = async (req, res) => {
  const payload = validateSignupInput(req.body);
  const result = await signupUser(payload);
  return res.status(201).json(result);
};

export const login = async (req, res) => {
  const payload = validateLoginInput(req.body);
  const result = await loginUser(payload);
  return res.status(200).json(result);
};

export const me = (req, res) => res.status(200).json({ user: req.user });
